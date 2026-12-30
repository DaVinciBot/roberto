/* Être assigné par quelqu'un d'autre : un message privé immédiat, sans retarder l'action. */

import type { Guild } from 'discord.js';
import { randomUUID } from 'node:crypto';
import type { Translate } from '../../core/i18n.js';
import type { Accounts } from './accounts.js';
import { dayOf } from './domain/dates.js';
import { effectiveSettings, type BureauSettings } from './domain/settings.js';
import { isOpen, type Task } from './domain/task.js';
import { nonceOf, type Delivery } from './reminderDelivery.js';
import type { TasksRepository } from './repository.js';
import { renderAssignment } from './views/reminder.js';
import type { Watch } from './watch.js';

export interface NoticeDeps {
	readonly repository: Pick<TasksRepository, 'settings'>;
	readonly accounts: Pick<Accounts, 'discordIdOf'>;
	readonly delivery: Delivery;
	readonly watch: Pick<Watch, 'failed'>;
	/** Un avis est parti : la panne finit si rien n'a échoué en chemin. */
	readonly sent: () => void;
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

/** Dit si l'avis est parti. */
async function notify(
	deps: NoticeDeps,
	{ guild, task }: Assignment,
	{ discordId, bureau }: { discordId: string; bureau: BureauSettings }
): Promise<boolean> {
	const { repository, delivery, t, now } = deps;
	const settings = effectiveSettings(bureau, await repository.settings.member(discordId));
	if (!settings.enabled || !settings.assignmentNotice) {
		return false;
	}
	const member = await delivery.bureauMember(guild, discordId);
	if (!member) {
		return false;
	}
	const post = await delivery.open(guild, member, 'dm');
	if (deps.isClosed()) {
		return false;
	}
	const message = renderAssignment(task, { discordId, inChannel: false, today: dayOf(now()) }, t);
	await post({ message, nonce: nonceOf(randomUUID()), tasks: [task] });
	return true;
}

/** Ne rejette jamais. Un avis manqué n'est pas réessayé. */
export async function sendNotices(deps: NoticeDeps, assignment: Assignment): Promise<void> {
	const { repository, accounts, watch } = deps;
	const { task, notionIds, actorId } = assignment;
	const message = "tâches : avis d'assignation non envoyé";
	try {
		const bureau = await repository.settings.bureau();
		if (!bureau.enabled || !isOpen(task.status)) {
			return;
		}
		let sent = false;
		for (const notionId of notionIds) {
			const discordId = accounts.discordIdOf(notionId);
			if (discordId === undefined || discordId === actorId) {
				continue;
			}
			try {
				sent = (await notify(deps, assignment, { discordId, bureau })) || sent;
			} catch (error) {
				watch.failed(error, { message, userId: discordId });
			}
		}
		if (sent) {
			deps.sent();
		}
	} catch (error) {
		watch.failed(error, { message, taskId: task.id });
	}
}
