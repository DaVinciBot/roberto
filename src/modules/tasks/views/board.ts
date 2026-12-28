/*
 * Le tableau d'un pôle : un seul message. Des personnes hors du bureau peuvent le lire :
 * ni lien vers Notion, ni description.
 */

import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	EmbedBuilder,
	userMention
} from 'discord.js';
import type { Translate, TranslationKey } from '../../../core/i18n.js';
import type { Accounts } from '../accounts.js';
import { deadlineDay } from '../domain/dates.js';
import { compareTasks, isOverdue } from '../domain/sorting.js';
import { isOpen, type Day, type Priority, type Task } from '../domain/task.js';
import type { Named } from '../store.js';

export interface MessagePayload {
	embeds: EmbedBuilder[];
	components: ActionRowBuilder<ButtonBuilder>[];
	/** Aucune notification : un tableau change souvent. */
	allowedMentions: { parse: [] };
}

export interface BoardContext {
	readonly today: Day;
	readonly accounts: Pick<Accounts, 'discordIdOf'>;
	readonly members: readonly Named[];
	/** L'heure des données, quand Notion ne répond pas. */
	readonly stale?: Date;
}

const EMOJI: Readonly<Record<Priority, string>> = {
	Urgente: '🟣',
	Haute: '🔴',
	Moyenne: '🟡',
	Basse: '🟢'
};
const NO_PRIORITY = '⚪';

const SHOWN = 20;
/** Vingt lignes et « et N autres » tiennent dans les 4096 caractères d'une description. */
const LINE_ROOM = Math.floor((4096 - 100) / SHOWN);
const ASSIGNEES_ROOM = 72;
const TITLE_MAX = 100;
const NAME_MAX = 24;
const POLE_MAX = 100;

const SHORT_DAY = new Intl.DateTimeFormat('fr-FR', {
	weekday: 'short',
	day: 'numeric',
	month: 'short',
	timeZone: 'UTC'
});
const DATA_TIME = new Intl.DateTimeFormat('fr-FR', {
	day: 'numeric',
	month: 'short',
	hour: '2-digit',
	minute: '2-digit',
	timeZone: 'Europe/Paris'
});
const GRAPHEMES = new Intl.Segmenter('fr');

/** Un texte écrit par quelqu'un d'autre : ni mise en forme, ni lien masqué, ni mention. */
export const escapeText = (text: string): string => text.replace(/[\\*_~`|[\]()<>]/g, '\\$&');

/** L'heure des données, quand Notion ne répond pas. */
export const staleText = (date: Date, t: Translate): string =>
	t('tasks:board.stale', { date: DATA_TIME.format(date) });

/** Sur une ligne, et coupé entre deux caractères visibles. */
function shorten(text: string, max: number): string {
	const line = text.replace(/\s+/g, ' ').trim();
	if (line.length <= max) {
		return line;
	}
	let kept = '';
	for (const { segment } of GRAPHEMES.segment(line)) {
		if (kept.length + segment.length >= max) {
			break;
		}
		kept += segment;
	}
	return `${kept.trimEnd()}…`;
}

/** Raccourci avant d'être échappé : un échappement n'est jamais coupé en deux. */
export function fitted(text: string, max: number, room: number): string {
	let length = max;
	let result = escapeText(shorten(text, length));
	while (result.length > room && length > 1) {
		length -= 1;
		result = escapeText(shorten(text, length));
	}
	return result;
}

/** Une mention si le compte est associé, sinon le nom Notion. */
function assignee(notionId: string, context: BoardContext, t: Translate): string {
	const discordId = context.accounts.discordIdOf(notionId);
	if (discordId !== undefined) {
		return userMention(discordId);
	}
	const member = context.members.find(({ id }) => id === notionId);
	return member ? fitted(member.name, NAME_MAX, 2 * NAME_MAX) : t('tasks:board.unknownName');
}

/** Ceux qui tiennent dans la place prévue, puis le nombre des autres. */
function assignees({ assigneeIds }: Task, context: BoardContext, t: Translate): string {
	if (assigneeIds.length === 0) {
		return t('tasks:board.unassigned');
	}
	const shown: string[] = [];
	for (const id of assigneeIds) {
		const next = assignee(id, context, t);
		if (shown.length > 0 && [...shown, next].join(', ').length > ASSIGNEES_ROOM) {
			break;
		}
		shown.push(next);
	}
	const others = assigneeIds.length - shown.length;
	return `${shown.join(', ')}${others > 0 ? ` +${String(others)}` : ''}`;
}

/** L'échéance, sinon le statut s'il n'est pas celui de départ. */
function when(task: Task, today: Day, t: Translate): string | undefined {
	if (!task.due) {
		return task.status === 'Pas commencée' ? undefined : task.status;
	}
	const date = SHORT_DAY.format(new Date(`${deadlineDay(task.due)}T12:00:00Z`));
	return isOverdue(task, today) ? t('tasks:board.overdue', { date }) : date;
}

/** `room` : la place de la ligne, saut de ligne compris. */
export function taskLine(
	task: Task,
	context: BoardContext,
	t: Translate,
	room = LINE_ROOM
): string {
	const emoji = task.priority ? EMOJI[task.priority] : NO_PRIORITY;
	const tail = [assignees(task, context, t), when(task, context.today, t)]
		.filter((part) => part !== undefined)
		.join(' · ');
	const left = room - `${emoji}  · ${tail}\n`.length;
	const title =
		task.title.trim() === '' ? t('tasks:board.untitled') : fitted(task.title, TITLE_MAX, left);
	return `${emoji} ${title} · ${tail}`;
}

function embedFor(
	pole: Named,
	tasks: readonly Task[],
	context: BoardContext,
	t: Translate
): EmbedBuilder {
	const open = tasks
		.filter((task) => task.poleIds.includes(pole.id) && isOpen(task.status))
		.sort(compareTasks(context.today));
	const name = fitted(pole.name, POLE_MAX, 2 * POLE_MAX);
	const others = open.length - SHOWN;
	const lines = open.slice(0, SHOWN).map((task) => taskLine(task, context, t));
	if (others > 0) {
		lines.push(t('tasks:board.others', { count: others }));
	}
	const embed = new EmbedBuilder()
		.setTitle(open.length === 0 ? name : t('tasks:board.title', { pole: name, count: open.length }))
		.setDescription(lines.length === 0 ? t('tasks:board.empty') : lines.join('\n'));
	if (context.stale) {
		embed.setFooter({ text: staleText(context.stale, t) });
	}
	return embed;
}

function buttons(poleId: string, t: Translate): ActionRowBuilder<ButtonBuilder> {
	const button = (customId: string, label: TranslationKey, style: ButtonStyle) =>
		new ButtonBuilder().setCustomId(customId).setLabel(t(label)).setStyle(style);
	return new ActionRowBuilder<ButtonBuilder>().addComponents(
		button(`tasks:new:${poleId}`, 'tasks:board.new', ButtonStyle.Primary),
		button(`tasks:open:${poleId}`, 'tasks:board.open', ButtonStyle.Secondary),
		button('tasks:mine:', 'tasks:board.mine', ButtonStyle.Secondary)
	);
}

export function renderBoard(
	pole: Named,
	tasks: readonly Task[],
	context: BoardContext,
	t: Translate
): MessagePayload {
	return {
		embeds: [embedFor(pole, tasks, context, t)],
		components: [buttons(pole.id, t)],
		allowedMentions: { parse: [] }
	};
}
