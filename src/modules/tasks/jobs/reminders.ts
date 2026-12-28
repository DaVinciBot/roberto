/*
 * Les rappels : chaque minute, le passage de chaque personne associée dont l'heure est venue et
 * qui ne l'a pas encore fait ce jour-là. Un jour entièrement manqué n'est pas rattrapé.
 */

import type { Guild } from 'discord.js';
import type { Alerter } from '../../../core/alerter.js';
import { defineJob, type JobDefinition } from '../../../discord/definitions.js';
import { sendNotices, type NoticeDeps } from '../assignmentNotice.js';
import type { TaskCache } from '../cache.js';
import { dayOf } from '../domain/dates.js';
import type { Day, Task } from '../domain/task.js';
import { createAlarm } from '../reminderAlarm.js';
import { createAttempts } from '../reminderAttempts.js';
import { createChecks } from '../reminderChecks.js';
import { createDayMemory } from '../reminderDay.js';
import { createDelivery, type DeliveryDeps } from '../reminderDelivery.js';
import { FAILURE, remind, type PersonDeps } from '../reminderPerson.js';
import type { Account, TasksRepository } from '../repository.js';
import type { TaskStore } from '../store.js';

export type RemindersDeps = DeliveryDeps &
	Pick<PersonDeps, 'accounts' | 'now'> &
	Pick<NoticeDeps, 'accounts'> & {
		readonly alerter: Alerter;
		readonly repository: TasksRepository;
		readonly store: Pick<TaskStore, 'get'>;
		readonly cache: Pick<TaskCache, 'all' | 'remove' | 'stale' | 'updatedAt'>;
	};

type Engine = RemindersDeps & PersonDeps & NoticeDeps;

/** Un passage. L'échec d'une personne n'arrête pas les autres. */
function createPass(engine: Engine, checks: ReturnType<typeof createChecks>) {
	const { repository, attempts, alarm, memory, now } = engine;
	let day: Day | undefined;

	return async (guild: Guild): Promise<void> => {
		const bureau = await repository.settings.bureau();
		if (!bureau.enabled) {
			return;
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
				return;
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
				await alarm.failed(error, { userId: discordId, message: FAILURE });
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
	const alarm = createAlarm(deps);
	const checks = createChecks(deps);
	const memory = createDayMemory(deps.repository.settings);
	let guild: Guild | undefined;
	let closed = false;
	const running = new Set<Promise<void>>();
	const engine: Engine = {
		...deps,
		alarm,
		memory,
		delivery: createDelivery(deps),
		attempts: createAttempts({ ...deps, reminders: deps.repository.reminders }),
		isClosed: () => closed
	};
	const pass = createPass(engine, checks);

	const track = (work: Promise<void>): Promise<void> => {
		running.add(work);
		void work.finally(() => running.delete(work));
		return work;
	};

	async function run(): Promise<void> {
		if (closed || !guild) {
			return;
		}
		try {
			await pass(guild);
		} catch (error) {
			await alarm.failed(error, { message: 'tâches : rappels non préparés' });
		}
	}

	return {
		job: jobOf(() => track(run())),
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
				void track(sendNotices(engine, { guild, task, notionIds, actorId }));
			}
		}
	};
}
