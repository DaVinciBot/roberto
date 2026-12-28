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
import { DataError, TransientError } from '../../core/errors.js';
import type { Translate } from '../../core/i18n.js';
import type { InteractionContext } from '../../discord/definitions.js';
import { replyPrivately, reportFailure } from '../../discord/replies.js';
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

/** Notion peut se taire plus d'une minute : la fiche n'attend pas sa description. */
const DESCRIPTION_WAIT_MS = 3_000;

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

/**
 * La description n'est pas au cache : sans elle, la fiche se montre quand même. Une
 * réponse ou un échec arrivé trop tard est absorbé.
 */
async function descriptionOf(
	{ store, outages: { description: watch } }: ConsultationDeps,
	id: string
): Promise<string | undefined> {
	let late = false;
	async function read(): Promise<string | undefined> {
		try {
			const text = await store.getDescription(id);
			watch.ended();
			return text;
		} catch (error) {
			const expected = error instanceof TransientError || error instanceof DataError;
			if (!expected && !late) {
				throw error;
			}
			const message = 'tâches : description sans réponse de Notion';
			watch.failed(error, { message, taskId: id });
			return undefined;
		}
	}
	let timer: NodeJS.Timeout | undefined;
	const timeout = new Promise<undefined>((resolve) => {
		timer = setTimeout(() => {
			late = true;
			resolve(undefined);
		}, DESCRIPTION_WAIT_MS);
	});
	try {
		return await Promise.race([read(), timeout]);
	} finally {
		clearTimeout(timer);
	}
}

/** `reread` : Notion vient de donner la tâche, elle n'est pas périmée. */
export async function cardMessage(
	deps: ConsultationDeps,
	task: Task,
	t: Translate,
	{ reread = false }: { reread?: boolean } = {}
): Promise<TaskMessage> {
	const { accounts, cache, now } = deps;
	const description = await descriptionOf(deps, task.id);
	const context = {
		accounts,
		members: cache.members(),
		poles: cache.poles(),
		now: now(),
		find: (id: string) => cache.get(id),
		...(!reread && cache.stale && { stale: cache.updatedAt }),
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

interface StatusChange {
	readonly taskId: string;
	readonly status: Status;
	/** Le statut sur lequel une question a été posée : s'il a changé, rien n'est écrit. */
	readonly askedOn?: string | undefined;
}

/** Dit pourquoi le statut n'a pas changé ; la fiche reste telle quelle. */
async function replyUnchanged(
	deps: ConsultationDeps,
	interaction: ButtonInteraction | AnySelectMenuInteraction,
	{ taskId, error }: { taskId: string; error: unknown },
	t: Translate
): Promise<void> {
	if (error instanceof TaskGoneError) {
		// La fiche ne vaut plus rien : ses boutons disparaissent.
		await interaction.editReply(textMessage(t('tasks:card.gone')));
		return;
	}
	const back = new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
		cardButton(taskId, t)
	);
	const answer = (text: string): Promise<void> => replyPrivately(interaction, text, [back]);
	if (error instanceof TransientError) {
		const message = 'tâches : statut sans réponse de Notion';
		deps.outages.status.failed(error, { message, userId: interaction.user.id });
		await answer(t('tasks:card.noAnswer'));
		return;
	}
	if (!(error instanceof DataError)) {
		throw error;
	}
	await reportFailure(deps, { source: 'tasks/status', error }, () =>
		answer(t('tasks:card.refused'))
	);
}

/** Change le statut depuis la fiche, qui montre alors le résultat. */
export async function changeStatus(
	deps: ConsultationDeps,
	interaction: ButtonInteraction | AnySelectMenuInteraction,
	{ taskId, status, askedOn }: StatusChange,
	{ t }: InteractionContext
): Promise<void> {
	await interaction.deferUpdate();
	const outcome = { moved: false };
	const unmoved = (current: Task): boolean => {
		// Déjà dans l'état demandé, par un premier « Oui » : rien à dire de plus.
		outcome.moved =
			askedOn !== undefined && current.status !== askedOn && current.status !== status;
		return !outcome.moved;
	};
	let task;
	try {
		task = await deps.service.changeStatus(interaction.user.id, taskId, status, unmoved);
	} catch (error) {
		await replyUnchanged(deps, interaction, { taskId, error }, t);
		return;
	}
	deps.outages.status.ended();
	const message = await cardMessage(deps, task, t, { reread: true });
	if (outcome.moved) {
		message.content = [t('tasks:cancel.moved'), message.content].filter(Boolean).join('\n');
	}
	await interaction.editReply(message);
}
