/*
 * Le ménage, une fois par jour à Paris : archiver les tâches finies, noter les départs du
 * bureau et effacer ce qui a fait son temps. Chaque étape peut être refaite sans dommage :
 * celle qui échoue est reprise plus tard, et un redémarrage les refait toutes.
 */

import type { Guild } from 'discord.js';
import type { Alerter } from '../../../core/alerter.js';
import { SYSTEM_ACTOR } from '../../../core/audit.js';
import { DataError, describeError } from '../../../core/errors.js';
import { newReference } from '../../../core/reference.js';
import { defineJob, type JobDefinition } from '../../../discord/definitions.js';
import type { Accounts } from '../accounts.js';
import type { Boards } from '../boards.js';
import { addDays, dayOf, hourOf } from '../domain/dates.js';
import type { Day } from '../domain/task.js';
import { isPassing } from '../reminderAttempts.js';
import { createDelivery, type DeliveryDeps } from '../reminderDelivery.js';
import type { Account, TasksRepository } from '../repository.js';
import { TaskGoneError, type TaskService } from '../service.js';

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

export type CleanupDeps = DeliveryDeps & {
	readonly repository: TasksRepository;
	readonly accounts: Pick<Accounts, 'load'>;
	readonly boards: Pick<Boards, 'channelOfPole' | 'refreshAll'>;
	readonly service: Pick<TaskService, 'changeStatus'>;
	readonly lastFullLoadDay: () => Day | undefined;
	readonly alerter: Alerter;
	readonly now: () => Date;
};

type Engine = CleanupDeps & { readonly isClosed: () => boolean };

interface Run {
	readonly guild: Guild;
	readonly today: Day;
}

type Step = (run: Run) => Promise<void>;

/** Les échecs d'une série : tous sont tentés, le plus grave remonte à la fin. */
function createFailures() {
	const errors: unknown[] = [];
	return {
		add: (error: unknown): void => void errors.push(error),
		get any(): boolean {
			return errors.length > 0;
		},
		/** Un échec qui ne passera pas tout seul d'abord : c'est lui qui alerte. */
		raise(): void {
			if (errors.length > 0) {
				throw errors.find((error) => !isPassing(error)) ?? errors[0];
			}
		}
	};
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
	const { repository, logger } = engine;
	return async ({ today }) => {
		const due = await repository.completions.dueBefore(addDays(today, 1 - ARCHIVE_DAYS));
		const failures = createFailures();
		for (const taskId of due) {
			if (engine.isClosed()) {
				break;
			}
			try {
				await archive(engine, taskId);
			} catch (error) {
				logger.warn({ taskId, err: describeError(error) }, 'tâches : archivage en échec');
				failures.add(error);
			}
		}
		failures.raise();
	};
}

type Doubt = 'bureau_role_missing' | 'all_accounts_departed';

interface Presence {
	readonly present: readonly string[];
	readonly gone: readonly string[];
	readonly unknownIds: readonly string[];
	readonly unknown: ReturnType<typeof createFailures>;
}

/** Qui a encore le rôle. Une erreur de Discord ne dit rien : ni présent, ni parti. */
async function presenceOf(
	engine: Engine,
	guild: Guild,
	accounts: readonly Account[]
): Promise<Presence> {
	const { bureauMember } = createDelivery(engine);
	const present: string[] = [];
	const gone: string[] = [];
	const unknownIds: string[] = [];
	const unknown = createFailures();
	for (const { discordId } of accounts) {
		if (engine.isClosed()) {
			break;
		}
		try {
			((await bureauMember(guild, discordId)) ? present : gone).push(discordId);
		} catch (error) {
			const context = { userId: discordId, err: describeError(error) };
			engine.logger.warn(context, 'tâches : appartenance au bureau non vérifiée');
			unknownIds.push(discordId);
			unknown.add(error);
		}
	}
	return { present, gone, unknownIds, unknown };
}

/** Tout est tenté ; `spare` nomme ceux dont le retour n'a pas pu être noté. */
async function mark(engine: Engine, { present, gone }: Presence, today: Day) {
	const { repository, logger } = engine;
	const failures = createFailures();
	const spare: string[] = [];
	const dates = [
		...present.map((discordId) => [discordId, null] as const),
		...gone.map((discordId) => [discordId, today] as const)
	];
	for (const [discordId, day] of dates) {
		try {
			await repository.accounts.markLeft(discordId, day);
		} catch (error) {
			const context = { userId: discordId, err: describeError(error) };
			logger.warn(context, 'tâches : départ ou retour non noté');
			failures.add(error);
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
		const orphans = await repository.settings.purgeOrphans();
		if (removed > 0 || orphans > 0) {
			logger.info({ removed, orphans }, 'tâches : comptes partis et réglages sans compte effacés');
		}
	} finally {
		await accounts.load();
		await boards.refreshAll();
	}
}

/** La référence est la même au journal et dans l'alerte (ADR 0007). */
async function alertWith({ alerter }: Engine, error: unknown, reference: string): Promise<void> {
	await alerter.alert({ source: 'tasks/menage', error, reference }).catch(() => undefined);
}

/**
 * Un problème de configuration ne doit effacer personne. Alerté à chaque passage qui le
 * constate, donc chaque jour : une alerte perdue n'est pas la dernière.
 */
async function doubt(engine: Engine, code: Doubt, accounts: number): Promise<void> {
	const reference = newReference();
	const error = new DataError('départs non notés, rôle du bureau à vérifier', code);
	const context = { accounts, reference, err: describeError(error) };
	engine.logger.error(context, 'tâches : départs non notés, rôle du bureau à vérifier');
	await alertWith(engine, error, reference);
}

function departuresStep(engine: Engine): Step {
	const { repository, bureauRoleId } = engine;

	return async ({ guild, today }) => {
		const accounts = await repository.accounts.list();
		const role = await guild.roles.fetch(bureauRoleId, { force: true });
		if (!role) {
			await doubt(engine, 'bureau_role_missing', accounts.length);
			return;
		}
		const found = await presenceOf(engine, guild, accounts);
		if (engine.isClosed()) {
			return;
		}
		// Personne de présent parmi plusieurs : un rôle remplacé, plutôt que tous partis.
		if (accounts.length > 1 && found.present.length === 0) {
			found.unknown.raise();
			await doubt(engine, 'all_accounts_departed', accounts.length);
			return;
		}
		const marked = await mark(engine, found, today);
		if (!engine.isClosed()) {
			// La purge efface par date : ceux dont on ne sait rien sont épargnés.
			await purge(engine, today, [...found.unknownIds, ...marked.spare]);
		}
		// L'étape reste à reprendre pour eux.
		marked.failures.raise();
		found.unknown.raise();
	};
}

const remindersStep =
	({ repository }: Engine): Step =>
	({ today }) =>
		repository.reminders.purgeBefore(addDays(today, -REMINDER_DAYS));

/** Le travail d'un jour : ce qui a réussi n'est pas refait, le reste est repris plus tard. */
function createDays(engine: Engine) {
	const { logger, now } = engine;
	// L'archivage en dernier : Notion en panne ne doit pas retarder les effacements.
	const steps = [
		['départs', departuresStep(engine)],
		['rappels', remindersStep(engine)],
		['archivage', archiveStep(engine)]
	] as const;
	const done = new Set<string>();
	let day: Day | undefined;
	let tries = 0;
	let nextAt = 0;
	let alerted = false;

	async function failed(step: string, error: unknown): Promise<void> {
		const reference = newReference();
		logger.warn({ step, reference, err: describeError(error) }, 'tâches : ménage à reprendre');
		if (!alerted && !isPassing(error)) {
			alerted = true;
			await alertWith(engine, error, reference);
		}
	}

	return async (guild: Guild): Promise<void> => {
		const today = dayOf(now());
		if (day !== today) {
			day = today;
			done.clear();
			tries = 0;
			nextAt = 0;
			alerted = false;
		}
		if (done.size === steps.length || now().getTime() < nextAt) {
			return;
		}
		for (const [name, step] of steps) {
			if (engine.isClosed()) {
				return;
			}
			if (done.has(name)) {
				continue;
			}
			try {
				await step({ guild, today });
				done.add(name);
			} catch (error) {
				await failed(name, error);
			}
		}
		if (done.size < steps.length) {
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
	const pass = createDays({ ...deps, isClosed: () => closed });

	function run(now: Date): Promise<void> {
		const due = hourOf(now) >= HOUR && deps.lastFullLoadDay() === dayOf(now);
		if (closed || !guild || !due) {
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
