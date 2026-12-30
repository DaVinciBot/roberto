/*
 * Le ménage, une fois par jour à Paris : archiver les tâches finies, noter les départs du
 * bureau et effacer ce qui a fait son temps. Chaque étape peut être refaite sans dommage :
 * celle qui échoue est reprise plus tard, et un redémarrage les refait toutes. Seul
 * l'archivage attend Notion : son silence ne doit pas retarder les effacements.
 */

import type { Guild } from 'discord.js';
import { SYSTEM_ACTOR } from '../../../core/audit.js';
import { DataError } from '../../../core/errors.js';
import { defineJob, type JobDefinition } from '../../../discord/definitions.js';
import type { Accounts } from '../accounts.js';
import type { Boards } from '../boards.js';
import { addDays, dayOf, hourOf } from '../domain/dates.js';
import type { Day } from '../domain/task.js';
import { findBureauMember } from '../reminderDelivery.js';
import type { Account, TasksRepository } from '../repository.js';
import { TaskGoneError, type TaskService } from '../service.js';
import { createWatch, type Watch, type WatchDeps } from '../watch.js';

/** Heure de Paris à partir de laquelle le ménage du jour est dû. */
const HOUR = 4;
/** Depuis la première fois que la tâche a été vue finie. */
const ARCHIVE_DAYS = 7;
const DEPARTED_DAYS = 30;
const REMINDER_DAYS = 30;
/** Entre deux reprises : 5 minutes, puis le double, une heure au plus. */
const FIRST_DELAY_MINUTES = 5;
const MAX_DELAY_MINUTES = 60;
/** Les passages ne tombent pas à la milliseconde près. */
const EARLY_MS = 5_000;

export type CleanupDeps = WatchDeps & {
	readonly bureauRoleId: string;
	readonly repository: TasksRepository;
	readonly accounts: Pick<Accounts, 'load'>;
	readonly boards: Pick<Boards, 'refreshAll'>;
	readonly service: Pick<TaskService, 'changeStatus'>;
	readonly lastFullLoadDay: () => Day | undefined;
};

type Engine = CleanupDeps & { readonly watch: Watch; readonly isClosed: () => boolean };

interface Run {
	readonly guild: Guild;
	readonly today: Day;
}

type Step = (run: Run) => Promise<void>;

/** Dans une série, tout est tenté et signalé ; l'étape échoue à la fin. */
function raise(errors: readonly unknown[]): void {
	if (errors.length > 0) {
		throw errors[0];
	}
}

async function archive({ service, repository }: Engine, taskId: string): Promise<void> {
	try {
		// Jugée sur la tâche relue : rouverte entre-temps, rien n'est écrit.
		await service.changeStatus(
			SYSTEM_ACTOR,
			taskId,
			'Archivée',
			(current) => current.status === 'Terminée'
		);
	} catch (error) {
		if (!(error instanceof TaskGoneError)) {
			throw error;
		}
	}
	// Archivée, rouverte ou disparue : sa fin notée ne sert plus.
	await repository.completions.forget(taskId);
}

/** Une tâche à la fois, pour ménager Notion. */
function archiveStep(engine: Engine): Step {
	const { repository, watch } = engine;
	return async ({ today }) => {
		const due = await repository.completions.dueBefore(addDays(today, 1 - ARCHIVE_DAYS));
		const failures: unknown[] = [];
		for (const taskId of due) {
			if (engine.isClosed()) {
				break;
			}
			try {
				await archive(engine, taskId);
			} catch (error) {
				watch.failed(error, { message: 'tâches : archivage en échec', taskId });
				failures.push(error);
			}
		}
		raise(failures);
	};
}

type Doubt = 'bureau_role_missing' | 'all_accounts_departed';

interface Presence {
	readonly present: readonly string[];
	readonly gone: readonly string[];
	readonly unknownIds: readonly string[];
	/** Pourquoi, dans le même ordre. */
	readonly unknown: readonly unknown[];
}

/** Qui a encore le rôle. Une erreur de Discord ne dit rien : ni présent, ni parti. */
async function presenceOf(
	engine: Engine,
	guild: Guild,
	accounts: readonly Account[]
): Promise<Presence> {
	const present: string[] = [];
	const gone: string[] = [];
	const unknownIds: string[] = [];
	const unknown: unknown[] = [];
	for (const { discordId } of accounts) {
		if (engine.isClosed()) {
			break;
		}
		try {
			const member = await findBureauMember(engine.bureauRoleId, guild, discordId);
			(member ? present : gone).push(discordId);
		} catch (error) {
			const message = 'tâches : appartenance au bureau non vérifiée';
			engine.watch.failed(error, { message, userId: discordId });
			unknownIds.push(discordId);
			unknown.push(error);
		}
	}
	return { present, gone, unknownIds, unknown };
}

/** Tout est tenté ; `spare` nomme ceux dont le retour n'a pas pu être noté. */
async function mark(engine: Engine, { present, gone }: Presence, today: Day) {
	const { repository, watch } = engine;
	const failures: unknown[] = [];
	const spare: string[] = [];
	const dates = [
		...present.map((discordId) => [discordId, null] as const),
		...gone.map((discordId) => [discordId, today] as const)
	];
	for (const [discordId, day] of dates) {
		try {
			await repository.accounts.markLeft(discordId, day);
		} catch (error) {
			const message = 'tâches : départ ou retour non noté';
			watch.failed(error, { message, userId: discordId });
			failures.push(error);
			// Son ancienne date de départ est peut-être encore là.
			if (day === null) {
				spare.push(discordId);
			}
		}
	}
	return { failures, spare };
}

/** La carte des comptes et les tableaux suivent, même après un effacement interrompu. */
async function purge(engine: Engine, today: Day, spare: readonly string[]): Promise<void> {
	const { repository, accounts, boards, logger } = engine;
	try {
		const before = addDays(today, 1 - DEPARTED_DAYS);
		const removed = await repository.accounts.purgeLeftBefore(before, spare);
		if (removed > 0) {
			logger.info({ removed }, 'tâches : comptes partis effacés');
		}
		const orphans = await repository.settings.purgeOrphans();
		if (orphans > 0) {
			logger.info({ orphans }, 'tâches : réglages sans compte effacés');
		}
	} finally {
		await accounts.load();
		await boards.refreshAll();
	}
}

/**
 * Un problème de configuration ne doit effacer personne. Il alerte une fois par jour, tant
 * qu'il dure.
 */
function doubt({ watch }: Engine, code: Doubt, accounts: number): void {
	const message = 'tâches : départs non notés, rôle du bureau à vérifier';
	watch.failed(new DataError(message, code), { message, accounts });
}

function departuresStep(engine: Engine): Step {
	const { repository, bureauRoleId } = engine;

	return async ({ guild, today }) => {
		const accounts = await repository.accounts.list();
		const role = await guild.roles.fetch(bureauRoleId, { force: true });
		if (!role) {
			doubt(engine, 'bureau_role_missing', accounts.length);
			return;
		}
		const found = await presenceOf(engine, guild, accounts);
		if (engine.isClosed()) {
			return;
		}
		// Personne de présent parmi plusieurs : un rôle remplacé, plutôt que tous partis.
		if (accounts.length > 1 && found.present.length === 0) {
			raise(found.unknown);
			doubt(engine, 'all_accounts_departed', accounts.length);
			return;
		}
		const marked = await mark(engine, found, today);
		if (!engine.isClosed()) {
			// La purge efface par date : ceux dont on ne sait rien sont épargnés.
			await purge(engine, today, [...found.unknownIds, ...marked.spare]);
		}
		// L'étape reste à reprendre pour eux.
		raise(marked.failures);
		raise(found.unknown);
	};
}

const remindersStep =
	({ repository }: Engine): Step =>
	({ today }) =>
		repository.reminders.purgeBefore(addDays(today, -REMINDER_DAYS));

/** Le travail d'un jour : ce qui a réussi n'est pas refait, le reste est repris plus tard. */
function createDays(engine: Engine) {
	const { now, watch, lastFullLoadDay } = engine;
	const always = (): boolean => true;
	const steps = [
		{ name: 'départs', step: departuresStep(engine), ready: always },
		{ name: 'rappels', step: remindersStep(engine), ready: always },
		// Sur des tâches relues ce jour-là. En dernier : le plus long, il ne retarde rien.
		{
			name: 'archivage',
			step: archiveStep(engine),
			ready: (today: Day) => lastFullLoadDay() === today
		}
	];
	const done = new Set<string>();
	let day: Day | undefined;
	let tries = 0;
	let nextAt = 0;

	return async (guild: Guild): Promise<void> => {
		const today = dayOf(now());
		if (day !== today) {
			day = today;
			done.clear();
			tries = 0;
			nextAt = 0;
		}
		if (done.size === steps.length || now().getTime() < nextAt) {
			return;
		}
		let failed = false;
		for (const { name, step, ready } of steps) {
			if (engine.isClosed()) {
				return;
			}
			if (done.has(name) || !ready(today)) {
				continue;
			}
			try {
				await step({ guild, today });
				done.add(name);
			} catch (error) {
				failed = true;
				watch.failed(error, { message: 'tâches : ménage à reprendre', step: name });
			}
		}
		if (done.size === steps.length) {
			watch.ended();
		} else if (failed) {
			const minutes = Math.min(FIRST_DELAY_MINUTES * 2 ** tries, MAX_DELAY_MINUTES);
			tries += 1;
			nextAt = now().getTime() + minutes * 60_000 - EARLY_MS;
		}
	};
}

function jobOf(run: (now: Date) => Promise<void>): JobDefinition {
	return defineJob({
		name: 'menage',
		description:
			'Après 4 h, archive les tâches terminées depuis 7 jours, note les départs du bureau et efface les données périmées.',
		everyMs: 60_000,
		botPermissions: {},
		intents: { Guilds: "Vérifier qu'un compte associé a encore le rôle du bureau." },
		run
	});
}

export function createCleanup(deps: CleanupDeps) {
	let guild: Guild | undefined;
	let closed = false;
	let running: Promise<void> | undefined;
	const watch = createWatch(deps, 'tasks/menage');
	const pass = createDays({ ...deps, watch, isClosed: () => closed });

	function run(now: Date): Promise<void> {
		if (closed || !guild || hourOf(now) < HOUR) {
			return Promise.resolve();
		}
		running = pass(guild);
		return running;
	}

	return {
		job: jobOf(run),
		start(server: Guild): void {
			guild = server;
		},
		/** Plus rien ne commence ; finit avec l'étape en cours. */
		async stop(): Promise<void> {
			closed = true;
			await Promise.allSettled([running]);
		}
	};
}
