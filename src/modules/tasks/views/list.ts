/* La liste privée de tâches : 25 par page, un menu pour en ouvrir une. */

import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	EmbedBuilder,
	StringSelectMenuBuilder,
	StringSelectMenuOptionBuilder,
	userMention,
	type MessageActionRowComponentBuilder
} from 'discord.js';
import type { Translate, TranslationKey } from '../../../core/i18n.js';
import { deadlineDay } from '../domain/dates.js';
import { isOpen, STATUSES, type Task } from '../domain/task.js';
import { clip } from '../drafts.js';
import { PAGE_SIZE, type Filters } from '../listing.js';
import type { Named } from '../store.js';
import { fitted, staleText, taskLine, type BoardContext } from './board.js';
import { longDay } from './confirmation.js';
import type { TaskMessage } from './message.js';

/** La place d'une ligne : 25 lignes et les filtres tiennent dans une description. */
const LINE_ROOM = Math.floor((4096 - 400) / PAGE_SIZE);
const MAX_OPTION = 100;
const POLE_ROOM = 100;

export interface ListContext extends BoardContext {
	readonly poles: readonly Named[];
	/** La personne qui regarde la liste. */
	readonly viewerId: string;
}

export interface Page {
	readonly filters: Filters;
	readonly tasks: readonly Task[];
	readonly page: number;
	readonly pages: number;
	readonly total: number;
}

/** `tasks:page:<page>:<personne>:<pôle>:<statut>:<en retard>`, moins de 100 caractères. */
function pageId(page: number, { person, poleId, status, overdue }: Filters): string {
	const parts = [String(page), person ?? '', poleId ?? '', status ?? '', overdue ? '1' : '0'];
	return `tasks:page:${parts.join(':')}`;
}

export function readPageId(argument: string): { page: number; filters: Filters } {
	const [page, person, poleId, status, overdue] = argument.split(':');
	const known = STATUSES.find((one) => one === status);
	return {
		page: Number.parseInt(page ?? '', 10) || 0,
		filters: {
			...(person && { person }),
			...(poleId && { poleId }),
			...(known && { status: known }),
			overdue: overdue === '1'
		}
	};
}

function filterLines({ filters }: Page, context: ListContext, t: Translate): string[] {
	const { person, poleId, status, overdue } = filters;
	const pole = context.poles.find(({ id }) => id === poleId);
	const other = person !== undefined && person !== context.viewerId;
	const named = pole
		? t('tasks:list.pole', { pole: fitted(pole.name, POLE_ROOM, 2 * POLE_ROOM) })
		: t('tasks:list.poleGone');
	return [
		...(other ? [t('tasks:list.person', { member: userMention(person) })] : []),
		...(poleId === undefined ? [] : [named]),
		...(status ? [t('tasks:list.status', { status })] : []),
		...(overdue ? [t('tasks:list.overdue')] : [])
	];
}

function embed(shown: Page, context: ListContext, t: Translate): EmbedBuilder {
	const { filters, tasks, page, pages, total } = shown;
	const mine = filters.person === context.viewerId;
	const title = t(mine ? 'tasks:list.mine' : 'tasks:list.all', { count: total });
	const heading = filterLines(shown, context, t);
	// Terminées et annulées finissent archivées : la liste ne les a pas toutes.
	if (filters.status && !isOpen(filters.status)) {
		heading.push(t('tasks:list.archived'));
	}
	const lines = tasks.map((task) => taskLine(task, context, t, LINE_ROOM));
	const body = lines.length > 0 ? lines : [t('tasks:list.empty')];
	const built = new EmbedBuilder()
		.setTitle(title)
		.setDescription([...heading, ...(heading.length > 0 ? [''] : []), ...body].join('\n'));
	const footer = [
		...(pages > 1 ? [t('tasks:list.page', { page: page + 1, pages })] : []),
		...(context.stale ? [staleText(context.stale, t)] : [])
	];
	return footer.length > 0 ? built.setFooter({ text: footer.join(' · ') }) : built;
}

function option(task: Task, t: Translate): StringSelectMenuOptionBuilder {
	const title = task.title.replace(/\s+/g, ' ').trim();
	const day = task.due && longDay(deadlineDay(task.due));
	return new StringSelectMenuOptionBuilder()
		.setLabel(clip(title, MAX_OPTION) || t('tasks:board.untitled'))
		.setDescription([task.status, day].filter(Boolean).join(' · '))
		.setValue(task.id);
}

function rows(shown: Page, t: Translate): ActionRowBuilder<MessageActionRowComponentBuilder>[] {
	const { filters, tasks, page, pages } = shown;
	if (tasks.length === 0) {
		return [];
	}
	const menu = new StringSelectMenuBuilder()
		.setCustomId('tasks:pick:')
		.setPlaceholder(t('tasks:list.pick'))
		.addOptions(tasks.map((task) => option(task, t)));
	const built = [new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(menu)];
	if (pages > 1) {
		const button = (to: number, label: TranslationKey) =>
			new ButtonBuilder()
				.setCustomId(pageId(to, filters))
				.setLabel(t(label))
				.setStyle(ButtonStyle.Secondary)
				.setDisabled(to < 0 || to >= pages);
		built.push(
			new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
				button(page - 1, 'tasks:list.previous'),
				button(page + 1, 'tasks:list.next')
			)
		);
	}
	return built;
}

export function renderList(shown: Page, context: ListContext, t: Translate): TaskMessage {
	return {
		content: '',
		embeds: [embed(shown, context, t)],
		components: rows(shown, t),
		allowedMentions: { parse: [] }
	};
}
