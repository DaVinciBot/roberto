/*
 * Les rappels : chaque minute, le passage de chaque personne associée dont l'heure est venue et
 * qui ne l'a pas encore fait ce jour-là. Un jour entièrement manqué n'est pas rattrapé.
 */

import type { Guild } from 'discord.js';
import { DataError } from '../../../core/errors.js';
import { defineJob, type JobDefinition } from '../../../discord/definitions.js';
import { sendNotices, type NoticeDeps } from '../assignmentNotice.js';
import type { TaskCache } from '../cache.js';
import { dayOf } from '../domain/dates.js';
import type { Day, Task } from '../domain/task.js';
import { createAttempts } from '../reminderAttempts.js';
import { createChecks } from '../reminderChecks.js';
import { createDayMemory } from '../reminderDay.js';
import { createDelivery, type DeliveryDeps } from '../reminderDelivery.js';
import { FAILURE, remind, type PersonDeps } from '../reminderPerson.js';
import type { Account, TasksRepository } from '../repository.js';
import type { TaskStore } from '../store.js';
import { createWatch, type Watch, type WatchDeps } from '../watch.js';

export type RemindersDeps = WatchDeps &
	Omit<DeliveryDeps, 'watch'> &
	Pick<PersonDeps, 'accounts'> &
	Pick<NoticeDeps, 'accounts'> & {
		readonly repository: TasksRepository;
		readonly store: Pick<TaskStore, 'get'>;
		readonly cache: Pick<TaskCache, 'all' | 'remove' | 'stale' | 'updatedAt'>;
	};

type Engine = RemindersDeps & PersonDeps;

/** Un passage. L'échec d'une personne n'arrête pas les autres. Vrai s'il est allé au bout. */
function createPass(engine: Engine, checks: ReturnType<typeof createChecks>) {
	const { repository, attempts, watch, memory, now } = engine;
	let day: Day | undefined;

	return async (guild: Guild): Promise<boolean> => {
		const bureau = await repository.settings.bureau();
		if (!bureau.enabled) {
			return true;
		}
		const today = dayOf(now());
		if (day !== today) {
			day = today;
			attempts.reset();
			checks.reset();
			memory.reset();
		}
		const run = { guild, bureau, today, verify: checks.pass() };
		const accounts = await repository.accounts.list();
		memory.keep(accounts);
		// Qui avait une page illisible passe après les autres, pour ne pas les retenir.
		const last = ({ discordId }: Account) => Number(checks.isSuspect(discordId));
		for (const account of [...accounts].sort((one, other) => last(one) - last(other))) {
			// Minuit passé, le passage suivant repart du nouveau jour.
			if (engine.isClosed() || dayOf(now()) !== today) {
				return false;
			}
			const { discordId } = account;
			// En attente après un échec : ni essai, ni panne finie.
			if (!attempts.holds.ready(discordId)) {
				continue;
			}
			try {
				await remind(engine, run, account);
			} catch (error) {
				attempts.holds.failed(discordId);
				watch.failed(error, { message: FAILURE, userId: discordId });
			}
		}
		return true;
	};
}

/**
 * Le passage et ses pannes. La panne finit avec un passage complet, sans échec et sans essai
 * en attente : servir une personne ne dit rien des autres.
 */
function createRun(engine: Engine, pass: (guild: Guild) => Promise<boolean>, outage: Outage) {
	const { attempts, now } = engine;

	return async (guild: Guild): Promise<void> => {
		const startedAt = now().getTime();
		outage.begin();
		try {
			const complete = await pass(guild);
			if (complete && !attempts.holds.failing(startedAt)) {
				outage.end();
			}
		} catch (error) {
			outage.failed(error, { message: 'tâches : rappels non préparés' });
		}
		const abandoned = attempts.newlyAbandoned();
		if (abandoned !== undefined) {
			// Le total change à chaque fois : l'alerteur ne prend pas l'alerte pour une répétition.
			const code = `reminder_abandoned:${String(abandoned)}`;
			const error = new DataError('rappels abandonnés après des envois incertains', code);
			outage.failed(error, { message: 'tâches : rappels abandonnés', total: abandoned });
		}
	};
}

type Outage = ReturnType<typeof createOutage>;

/** La panne des rappels, et si le passage en cours a eu un échec. */
function createOutage(watch: Watch) {
	let failing = false;
	return {
		begin: (): void => {
			failing = false;
		},
		failed: (...[error, context]: Parameters<Watch['failed']>): void => {
			failing = true;
			watch.failed(error, context);
		},
		end: (): void => {
			if (!failing) {
				watch.ended('tâches : rappels rétablis');
			}
		}
	};
}

function jobOf(run: () => Promise<void>): JobDefinition {
	return defineJob({
		name: 'rappels',
		description:
			"Envoie chaque jour les rappels d'échéance, en message privé ou dans le salon du pôle.",
		everyMs: 60_000,
		botPermissions: {
			ViewChannel: "Accéder au salon d'un pôle pour y rappeler des tâches.",
			SendMessages: 'Envoyer un rappel, ou signaler des messages privés fermés, dans ce salon.',
			EmbedLinks: 'Afficher la mise en forme des rappels.'
		},
		intents: { Guilds: "Retrouver les salons des pôles et les rôles d'une personne." },
		run
	});
}

export function createReminders(deps: RemindersDeps) {
	const outage = createOutage(createWatch(deps, 'tasks/envoi-rappels'));
	const noticeWatch = createWatch(deps, 'tasks/avis');
	let guild: Guild | undefined;
	let closed = false;
	const running = new Set<Promise<void>>();
	const isClosed = (): boolean => closed;
	const memory = createDayMemory(deps.repository.settings);
	const engine: Engine = {
		...deps,
		watch: outage,
		memory,
		delivery: createDelivery({ ...deps, watch: outage }),
		attempts: createAttempts({ ...deps, watch: outage, reminders: deps.repository.reminders }),
		isClosed
	};
	const delivery = createDelivery({ ...deps, watch: noticeWatch });
	const notices: NoticeDeps = { ...deps, watch: noticeWatch, delivery, isClosed };
	const checks = createChecks(engine);
	const run = createRun(engine, createPass(engine, checks), outage);

	const track = (work: Promise<void>): Promise<void> => {
		running.add(work);
		void work.finally(() => running.delete(work));
		return work;
	};

	return {
		job: jobOf(() => (closed || !guild ? Promise.resolve() : track(run(guild)))),
		start(server: Guild): void {
			guild = server;
		},
		/** Les réglages personnels d'une personne ont changé. */
		forget: memory.forget,
		/** Plus aucun envoi ne commence ; finit avec ceux en cours, sans attendre Notion. */
		async stop(): Promise<void> {
			closed = true;
			checks.stop();
			await Promise.allSettled(running);
			await engine.attempts.flush();
		},
		assigned: (task: Task, notionIds: readonly string[], actorId: string): void => {
			if (!closed && guild) {
				void track(sendNotices(notices, { guild, task, notionIds, actorId }));
			}
		}
	};
}
