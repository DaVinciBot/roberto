/*
 * Le passage d'une personne, à son heure : ce qui lui est dû, relu dans Notion, puis envoyé à
 * chaque destination. Juste avant d'envoyer, réglages, association et jour sont revérifiés.
 */

import type { Guild, GuildMember } from 'discord.js';
import type { Translate } from '../../core/i18n.js';
import type { Accounts } from './accounts.js';
import type { Boards } from './boards.js';
import type { TaskCache } from './cache.js';
import { dayOf, hourOf } from './domain/dates.js';
import { destinationsOf, dueForReminder, type DestinationKey } from './domain/reminders.js';
import { effectiveSettings, type BureauSettings } from './domain/settings.js';
import type { Day, Task } from './domain/task.js';
import type { Alarm } from './reminderAlarm.js';
import type { Attempts } from './reminderAttempts.js';
import { MAX_CHECKED, type Checked, type Verify } from './reminderChecks.js';
import type { DayMemory } from './reminderDay.js';
import { nonceOf, type Delivery, type Post } from './reminderDelivery.js';
import type { Account, TasksRepository } from './repository.js';
import { renderReminder } from './views/reminder.js';

/** Sans le rôle, la personne n'est revérifiée qu'au bout d'une heure. */
const NO_ROLE_MINUTES = 60;
export const FAILURE = 'tâches : rappel non envoyé';

export interface PersonDeps {
	readonly repository: Pick<TasksRepository, 'settings'>;
	readonly cache: Pick<TaskCache, 'all' | 'stale'>;
	readonly accounts: Pick<Accounts, 'notionIdOf'>;
	readonly boards: Pick<Boards, 'channelOfPole'>;
	readonly attempts: Attempts;
	readonly delivery: Delivery;
	readonly alarm: Alarm;
	readonly memory: DayMemory;
	readonly t: Translate;
	readonly now: () => Date;
	readonly isClosed: () => boolean;
}

export interface Run {
	readonly guild: Guild;
	readonly bureau: BureauSettings;
	readonly today: Day;
	readonly verify: Verify;
}

interface Person {
	readonly account: Account;
	readonly settings: BureauSettings;
}

interface Plan {
	/** Ce qui peut partir maintenant, par destination. */
	readonly ready: readonly [DestinationKey, Task[]][];
	readonly keys: readonly DestinationKey[];
	/** Une destination attend son prochain essai. */
	readonly waiting: boolean;
}

/** Les tâches qu'une destination reçoit, avec les réglages donnés. */
function groupsOf({ boards }: PersonDeps, tasks: readonly Task[], { destination }: BureauSettings) {
	return destinationsOf(tasks, destination, boards.channelOfPole);
}

async function plan(
	deps: PersonDeps,
	{ today }: Run,
	{ account: { discordId }, settings }: Person,
	tasks: readonly Task[]
): Promise<Plan> {
	const ready: [DestinationKey, Task[]][] = [];
	const keys: DestinationKey[] = [];
	let waiting = false;
	for (const [destination, list] of groupsOf(deps, tasks, settings)) {
		keys.push(destination);
		const state = await deps.attempts.state({ discordId, day: today, destination });
		waiting ||= state === 'wait';
		if (state === 'ready') {
			ready.push([destination, list]);
		}
	}
	return { ready, keys, waiting };
}

interface Sending {
	readonly member: GuildMember;
	readonly destination: DestinationKey;
	/** Ce que Notion a confirmé, et ce qui est seulement compté. */
	readonly checked: Checked;
	readonly unchecked: readonly Task[];
}

/** La personne telle qu'elle est maintenant ; rien si plus rien ne doit partir. */
async function current(
	deps: PersonDeps,
	{ today }: Run,
	{ account }: Person
): Promise<BureauSettings | undefined> {
	const { repository, accounts, now, isClosed } = deps;
	const { discordId, notionId } = account;
	const bureau = await repository.settings.bureau();
	const settings = effectiveSettings(bureau, await repository.settings.member(discordId));
	const still =
		!isClosed() &&
		settings.enabled &&
		dayOf(now()) === today &&
		hourOf(now()) >= settings.hour &&
		accounts.notionIdOf(discordId) === notionId;
	return still ? settings : undefined;
}

/** Le message revérifié, prêt à poster. */
async function prepare(
	deps: PersonDeps,
	run: Run,
	{ person, sending, post }: { person: Person; sending: Sending; post: Post }
): Promise<(() => Promise<void>) | undefined> {
	const { discordId, notionId } = person.account;
	const { destination, checked, unchecked } = sending;
	const settings = await current(deps, run, person);
	if (!settings) {
		return undefined;
	}
	const due = dueForReminder(checked.tasks, notionId, settings, run.today);
	const tasks = groupsOf(deps, due, settings).get(destination);
	if (!tasks) {
		return undefined;
	}
	const rest = dueForReminder(unchecked, notionId, settings, run.today);
	const more = groupsOf(deps, rest, settings).get(destination)?.length ?? 0;
	const to = { discordId, inChannel: destination !== 'dm', today: run.today };
	const message = renderReminder({ tasks, more, stale: checked.stale }, to, deps.t);
	const nonce = nonceOf('rappel', discordId, destination, run.today);
	return () => post({ message, nonce, tasks });
}

async function sendOne(
	deps: PersonDeps,
	run: Run,
	{ person, sending }: { person: Person; sending: Sending }
): Promise<void> {
	const { attempts, delivery, alarm } = deps;
	const { discordId } = person.account;
	const { member, destination } = sending;
	const key = `${discordId}|${destination}`;
	try {
		await attempts.deliver({ discordId, day: run.today, destination }, async () => {
			const post = await delivery.open(run.guild, member, destination);
			return prepare(deps, run, { person, sending, post });
		});
		alarm.recovered(key);
	} catch (error) {
		await alarm.failed(key, error, { userId: discordId, message: FAILURE });
	}
}

/** Les réglages de la personne, si son passage est à faire maintenant. */
async function awaited(
	{ memory, now }: PersonDeps,
	{ bureau }: Run,
	account: Account
): Promise<Person | undefined> {
	const settings = effectiveSettings(bureau, await memory.own(account));
	const due =
		settings.enabled &&
		hourOf(now()) >= settings.hour &&
		!memory.isPassed(account.discordId, settings.hour);
	return due ? { account, settings } : undefined;
}

/** Envoie à chaque destination. Vrai si le passage est terminé. */
async function sendAll(
	deps: PersonDeps,
	run: Run,
	{ person, candidates, asked }: { person: Person; candidates: Task[]; asked: readonly Task[] }
): Promise<boolean> {
	const { discordId, notionId } = person.account;
	const checked = await run.verify(asked);
	if (!checked) {
		return false;
	}
	const ids = new Set(asked.map(({ id }) => id));
	const unchecked = candidates.filter(({ id }) => !ids.has(id));
	const due = dueForReminder(checked.tasks, notionId, person.settings, run.today);
	const found = await plan(deps, run, person, due);
	if (found.ready.length > 0) {
		const member = await deps.delivery.bureauMember(run.guild, discordId);
		if (!member) {
			deps.attempts.holds.wait(discordId, NO_ROLE_MINUTES);
			return false;
		}
		// La personne se lit de nouveau : ses échecs sont oubliés.
		deps.attempts.holds.delete(discordId);
		for (const [destination] of found.ready) {
			if (deps.isClosed()) {
				return false;
			}
			const sending = { member, destination, checked, unchecked };
			await sendOne(deps, run, { person, sending });
		}
	}
	// Des tâches non relues restent : une destination vide n'est pas pour autant réglée.
	const left = unchecked.length > 0 ? [...groupsOf(deps, candidates, person.settings).keys()] : [];
	return (
		!found.waiting &&
		[...left, ...found.keys].every((destination) =>
			deps.attempts.isDone({ discordId, day: run.today, destination })
		)
	);
}

export async function remind(deps: PersonDeps, run: Run, account: Account): Promise<void> {
	const person = await awaited(deps, run, account);
	if (!person) {
		return;
	}
	const { discordId, notionId } = account;
	const { settings } = person;
	const candidates = dueForReminder(deps.cache.all(), notionId, settings, run.today);
	const { ready, waiting } = await plan(deps, run, person, candidates);
	if (ready.length === 0) {
		// Un cache en retard peut ne rien montrer : ce passage n'est pas fini.
		if (!waiting && (candidates.length > 0 || !deps.cache.stale)) {
			deps.memory.pass(discordId, settings.hour);
		}
		return;
	}
	const asked = new Map(
		ready.flatMap(([, tasks]) => tasks.slice(0, MAX_CHECKED)).map((task) => [task.id, task])
	);
	const complete = await sendAll(deps, run, { person, candidates, asked: [...asked.values()] });
	if (complete && !waiting) {
		deps.memory.pass(discordId, settings.hour);
	}
}
