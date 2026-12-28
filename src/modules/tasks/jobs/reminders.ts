/*
 * Les rappels : chaque minute, pour chaque personne associée dont l'heure est passée et qui n'a
 * rien reçu ce jour-là. Un jour entièrement manqué n'est pas rattrapé.
 */

import type { Guild, GuildMember } from 'discord.js';
import type { Alerter } from '../../../core/alerter.js';
import { defineJob, type JobDefinition } from '../../../discord/definitions.js';
import { sendNotices, type NoticeDeps } from '../assignmentNotice.js';
import type { TaskCache } from '../cache.js';
import { dayOf, hourOf } from '../domain/dates.js';
import { destinationsOf, dueForReminder, type DestinationKey } from '../domain/reminders.js';
import { effectiveSettings, type BureauSettings } from '../domain/settings.js';
import { isOpen, type Day, type Task } from '../domain/task.js';
import { createAlarm } from '../reminderAlarm.js';
import { createAttempts, type Attempts } from '../reminderAttempts.js';
import { createChecks, type Checked, type Verify } from '../reminderChecks.js';
import { createDelivery, nonceOf, type DeliveryDeps } from '../reminderDelivery.js';
import type { Account, TasksRepository } from '../repository.js';
import type { TaskStore } from '../store.js';
import { renderReminder } from '../views/reminder.js';

/** Sans le rôle, la personne n'est revérifiée qu'au bout d'une heure. */
const NO_ROLE_MINUTES = 60;
const FAILURE = 'tâches : rappel non envoyé';

export type RemindersDeps = DeliveryDeps &
	Pick<NoticeDeps, 'accounts' | 'now'> & {
		readonly alerter: Alerter;
		readonly repository: TasksRepository;
		readonly store: Pick<TaskStore, 'get'>;
		readonly cache: Pick<TaskCache, 'all' | 'remove' | 'updatedAt'>;
	};

type Engine = RemindersDeps &
	NoticeDeps & {
		readonly attempts: Attempts;
	};

interface Run {
	readonly guild: Guild;
	readonly bureau: BureauSettings;
	readonly today: Day;
	readonly verify: Verify;
}

interface Person {
	readonly account: Account;
	readonly settings: BureauSettings;
}

/** Les réglages de la personne, si elle a peut-être quelque chose à recevoir maintenant. */
async function awaited(
	{ repository, cache, now }: Engine,
	{ bureau }: Run,
	account: Account
): Promise<Person | undefined> {
	const { discordId, notionId } = account;
	const some = cache
		.all()
		.some((task) => task.due && isOpen(task.status) && task.assigneeIds.includes(notionId));
	if (!some) {
		return undefined;
	}
	const settings = effectiveSettings(bureau, await repository.settings.member(discordId));
	return settings.enabled && hourOf(now()) >= settings.hour ? { account, settings } : undefined;
}

/** Ce qui reste à envoyer, par destination. */
async function pendingGroups(
	{ boards, attempts }: Engine,
	{ today }: Run,
	{ account: { discordId }, settings }: Person,
	tasks: readonly Task[]
): Promise<[DestinationKey, Task[]][]> {
	const groups = destinationsOf(tasks, settings.destination, boards.channelOfPole);
	const found: [DestinationKey, Task[]][] = [];
	for (const [destination, list] of groups) {
		if (await attempts.pending({ discordId, day: today, destination })) {
			found.push([destination, list]);
		}
	}
	return found;
}

interface Sending {
	readonly member: GuildMember;
	readonly destination: DestinationKey;
	readonly tasks: readonly Task[];
	readonly checked: Checked;
}

async function sendOne(engine: Engine, run: Run, person: Person, sending: Sending): Promise<void> {
	const { attempts, delivery, alarm, boards, t } = engine;
	const { guild, today } = run;
	const { discordId } = person.account;
	const { member, destination, tasks, checked } = sending;
	const { destination: wanted } = person.settings;
	const unchecked = destinationsOf(checked.unchecked, wanted, boards.channelOfPole);
	const to = { discordId, inChannel: destination !== 'dm', today };
	const more = unchecked.get(destination)?.length ?? 0;
	const message = renderReminder({ tasks, more, stale: checked.stale }, to, t);
	const nonce = nonceOf('rappel', discordId, destination, today);
	const key = `${discordId}|${destination}`;
	try {
		await attempts.deliver({ discordId, day: today, destination }, () =>
			delivery.send({ guild, member, destination, message, nonce, tasks })
		);
		alarm.recovered(key);
	} catch (error) {
		await alarm.failed(key, error, { userId: discordId, message: FAILURE });
	}
}

async function remind(engine: Engine, run: Run, account: Account): Promise<void> {
	const person = await awaited(engine, run, account);
	if (!person) {
		return;
	}
	const { discordId, notionId } = account;
	const due = (tasks: readonly Task[]) =>
		dueForReminder(tasks, notionId, person.settings, run.today);
	const candidates = due(engine.cache.all());
	if ((await pendingGroups(engine, run, person, candidates)).length === 0) {
		return;
	}
	const checked = await run.verify(discordId, candidates);
	if (!checked) {
		return;
	}
	const groups = await pendingGroups(engine, run, person, due(checked.tasks));
	if (groups.length === 0) {
		return;
	}
	const member = await engine.delivery.bureauMember(run.guild, discordId);
	if (!member) {
		engine.attempts.holds.wait(discordId, NO_ROLE_MINUTES);
		return;
	}
	engine.attempts.holds.delete(discordId);
	for (const [destination, tasks] of groups) {
		if (engine.isClosed()) {
			return;
		}
		await sendOne(engine, run, person, { member, destination, tasks, checked });
	}
}

/** Un passage. L'échec d'une personne n'arrête pas les autres. */
function createPass(engine: Engine) {
	const { repository, attempts, alarm, now } = engine;
	const checks = createChecks(engine);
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
			alarm.reset();
			checks.reset();
		}
		const run = { guild, bureau, today, verify: checks.pass() };
		for (const account of await repository.accounts.list()) {
			if (engine.isClosed()) {
				return;
			}
			const { discordId } = account;
			// En attente après un échec : ni essai, ni panne finie.
			if (!attempts.holds.ready(discordId)) {
				continue;
			}
			try {
				await remind(engine, run, account);
				alarm.recovered(discordId);
			} catch (error) {
				attempts.holds.failed(discordId);
				await alarm.failed(discordId, error, { userId: discordId, message: FAILURE });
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
	let guild: Guild | undefined;
	let closed = false;
	const running = new Set<Promise<void>>();
	const engine: Engine = {
		...deps,
		alarm,
		delivery: createDelivery(deps),
		attempts: createAttempts({ ...deps, reminders: deps.repository.reminders }),
		isClosed: () => closed
	};
	const pass = createPass(engine);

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
			alarm.recovered('passage');
		} catch (error) {
			await alarm.failed('passage', error, { message: 'tâches : rappels non préparés' });
		}
	}

	return {
		job: jobOf(() => track(run())),
		start(server: Guild): void {
			guild = server;
		},
		/** Plus aucun envoi ne commence ; finit avec ceux en cours. */
		async stop(): Promise<void> {
			closed = true;
			await Promise.allSettled(running);
		},
		assigned: (task: Task, notionIds: readonly string[], actorId: string): void => {
			if (!closed && guild) {
				void track(sendNotices(engine, { guild, task, notionIds, actorId }));
			}
		}
	};
}
