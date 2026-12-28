/* Être assigné par quelqu'un d'autre : un message immédiat, sans retarder l'action. */

import type { Guild } from 'discord.js';
import { randomUUID } from 'node:crypto';
import type { Translate } from '../../core/i18n.js';
import type { Accounts } from './accounts.js';
import type { Boards } from './boards.js';
import { dayOf } from './domain/dates.js';
import { destinationsOf } from './domain/reminders.js';
import { effectiveSettings, type BureauSettings } from './domain/settings.js';
import { isOpen, type Task } from './domain/task.js';
import type { Alarm } from './reminderAlarm.js';
import { nonceOf, type Delivery } from './reminderDelivery.js';
import type { TasksRepository } from './repository.js';
import { renderAssignment } from './views/reminder.js';

export interface NoticeDeps {
	readonly repository: Pick<TasksRepository, 'settings'>;
	readonly accounts: Pick<Accounts, 'discordIdOf'>;
	readonly boards: Pick<Boards, 'channelOfPole'>;
	readonly delivery: Delivery;
	readonly alarm: Alarm;
	readonly t: Translate;
	readonly now: () => Date;
	/** L'arrêt a commencé : plus rien ne part. */
	readonly isClosed: () => boolean;
}

export interface Assignment {
	readonly guild: Guild;
	readonly task: Task;
	readonly notionIds: readonly string[];
	readonly actorId: string;
}

async function notify(
	deps: NoticeDeps,
	{ guild, task }: Assignment,
	{ discordId, bureau }: { discordId: string; bureau: BureauSettings }
): Promise<void> {
	const { repository, boards, delivery, t, now } = deps;
	const settings = effectiveSettings(bureau, await repository.settings.member(discordId));
	if (!settings.enabled || !settings.assignmentNotice) {
		return;
	}
	const member = await delivery.bureauMember(guild, discordId);
	if (!member) {
		return;
	}
	const groups = destinationsOf([task], settings.destination, boards.channelOfPole);
	for (const destination of groups.keys()) {
		if (deps.isClosed()) {
			return;
		}
		const inChannel = destination !== 'dm';
		const to = { discordId, inChannel, today: dayOf(now()) };
		const message = renderAssignment(task, to, t);
		const nonce = nonceOf(randomUUID());
		await delivery.send({ guild, member, destination, message, nonce, tasks: [task] });
	}
}

/** Ne rejette jamais. Un avis manqué n'est pas réessayé. */
export async function sendNotices(deps: NoticeDeps, assignment: Assignment): Promise<void> {
	const { repository, accounts, alarm } = deps;
	const { task, notionIds, actorId } = assignment;
	const message = "tâches : avis d'assignation non envoyé";
	try {
		const bureau = await repository.settings.bureau();
		if (!bureau.enabled || !isOpen(task.status)) {
			return;
		}
		for (const notionId of notionIds) {
			const discordId = accounts.discordIdOf(notionId);
			if (discordId === undefined || discordId === actorId) {
				continue;
			}
			const key = `avis|${discordId}`;
			try {
				await notify(deps, assignment, { discordId, bureau });
				alarm.recovered(key);
			} catch (error) {
				await alarm.failed(key, error, { userId: discordId, message });
			}
		}
	} catch (error) {
		await alarm.failed('avis', error, { message });
	}
}
