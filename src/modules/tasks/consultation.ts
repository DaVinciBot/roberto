/*
 * Ce que partagent les commandes, boutons et menus qui montrent ou changent une tâche :
 * la liste, la fiche, et les réponses quand la tâche ou Notion manque.
 */

import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	MessageFlags,
	userMention,
	type AnySelectMenuInteraction,
	type ButtonInteraction,
	type ChatInputCommandInteraction,
	type MessageActionRowComponentBuilder
} from 'discord.js';
import { DataError, describeError, TransientError } from '../../core/errors.js';
import type { Translate } from '../../core/i18n.js';
import type { InteractionContext } from '../../discord/definitions.js';
import { replyPrivately } from '../../discord/replies.js';
import type { TaskCache } from './cache.js';
import type { CreationDeps } from './creation.js';
import { dayOf } from './domain/dates.js';
import type { Status, Task } from './domain/task.js';
import { pageOf, selectTasks, type Filters } from './listing.js';
import { TaskGoneError } from './service.js';
import type { TaskStore } from './store.js';
import { renderCard } from './views/card.js';
import { renderList } from './views/list.js';
import { textMessage, type TaskMessage } from './views/message.js';

export type ConsultationDeps = CreationDeps & {
	readonly cache: Pick<TaskCache, 'get' | 'all' | 'poles' | 'members' | 'stale' | 'updatedAt'>;
	readonly store: Pick<TaskStore, 'getDescription'>;
};

/** La liste filtrée, ou ce qui manque pour la faire. */
export function listMessage(
	deps: ConsultationDeps,
	{ filters, page, viewerId }: { filters: Filters; page: number; viewerId: string },
	t: Translate
): TaskMessage {
	const { accounts, cache, now } = deps;
	const { person } = filters;
	const notionId = person === undefined ? undefined : accounts.notionIdOf(person);
	if (person !== undefined && notionId === undefined) {
		return textMessage(
			person === viewerId
				? t('tasks:list.linkSelf')
				: t('tasks:list.linkOther', { member: userMention(person) })
		);
	}
	const today = dayOf(now());
	const tasks = selectTasks(cache.all(), { filters, notionId, today });
	const shown = pageOf(tasks, page);
	const context = {
		today,
		accounts,
		viewerId,
		members: cache.members(),
		poles: cache.poles(),
		...(cache.stale && { stale: cache.updatedAt })
	};
	const { items, ...position } = shown;
	return renderList({ filters, tasks: items, total: tasks.length, ...position }, context, t);
}

/** La liste, en réponse privée. Tout vient du cache : la réponse est immédiate. */
export async function replyList(
	deps: ConsultationDeps,
	interaction: ButtonInteraction | ChatInputCommandInteraction,
	filters: Filters,
	t: Translate
): Promise<void> {
	const message = listMessage(deps, { filters, page: 0, viewerId: interaction.user.id }, t);
	await interaction.reply({ ...message, flags: MessageFlags.Ephemeral });
}

/** La description n'est pas au cache : sans elle, la fiche se montre quand même. */
async function descriptionOf(
	{ store, logger }: ConsultationDeps,
	id: string
): Promise<string | undefined> {
	try {
		return await store.getDescription(id);
	} catch (error) {
		if (!(error instanceof TransientError || error instanceof DataError)) {
			throw error;
		}
		logger.warn({ err: describeError(error) }, 'tâches : description sans réponse de Notion');
		return undefined;
	}
}

export async function cardMessage(
	deps: ConsultationDeps,
	task: Task,
	t: Translate
): Promise<TaskMessage> {
	const { accounts, cache, now } = deps;
	const description = await descriptionOf(deps, task.id);
	const context = {
		accounts,
		members: cache.members(),
		poles: cache.poles(),
		now: now(),
		find: (id: string) => cache.get(id),
		...(cache.stale && { stale: cache.updatedAt }),
		description
	};
	return renderCard(task, context, t);
}

/** La tâche d'un identifiant venu de Discord, ou la réponse qui dit qu'elle manque. */
export async function findTask(
	{ cache }: ConsultationDeps,
	interaction: ButtonInteraction | AnySelectMenuInteraction,
	pageId: string,
	t: Translate
): Promise<Task | undefined> {
	const task = cache.get(pageId);
	if (!task) {
		await replyPrivately(interaction, t('tasks:card.unknown'));
	}
	return task;
}

/** La fiche, dans un nouveau message privé. */
export async function openCard(
	deps: ConsultationDeps,
	interaction: ButtonInteraction | AnySelectMenuInteraction,
	pageId: string,
	{ t }: InteractionContext
): Promise<void> {
	const task = await findTask(deps, interaction, pageId, t);
	if (!task) {
		return;
	}
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	const message = await cardMessage(deps, task, t);
	await interaction.followUp({ ...message, flags: MessageFlags.Ephemeral });
}

export const cardButton = (taskId: string, t: Translate): ButtonBuilder =>
	new ButtonBuilder()
		.setCustomId(`tasks:card:${taskId}`)
		.setLabel(t('tasks:card.reopen'))
		.setStyle(ButtonStyle.Secondary);

/** Change le statut depuis la fiche, qui montre alors le résultat. */
export async function changeStatus(
	deps: ConsultationDeps,
	interaction: ButtonInteraction | AnySelectMenuInteraction,
	{ taskId, status }: { taskId: string; status: Status },
	{ t, logger }: InteractionContext
): Promise<void> {
	await interaction.deferUpdate();
	let task;
	try {
		task = await deps.service.changeStatus(interaction.user.id, taskId, status);
	} catch (error) {
		if (error instanceof TaskGoneError) {
			// La fiche ne vaut plus rien : ses boutons disparaissent.
			await interaction.editReply(textMessage(t('tasks:card.gone')));
			return;
		}
		if (!(error instanceof TransientError)) {
			throw error;
		}
		logger.warn({ err: describeError(error) }, 'tâches : statut sans réponse de Notion');
		const back = new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
			cardButton(taskId, t)
		);
		await replyPrivately(interaction, t('tasks:card.noAnswer'), [back]);
		return;
	}
	await interaction.editReply(await cardMessage(deps, task, t));
}
