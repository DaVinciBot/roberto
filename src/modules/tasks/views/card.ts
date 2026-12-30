/*
 * La fiche privée d'une tâche, et la question avant de l'annuler. Titres, noms et
 * description sont échappés ; un encadré ne notifie personne.
 */

import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	EmbedBuilder,
	StringSelectMenuBuilder,
	StringSelectMenuOptionBuilder,
	type APIEmbedField,
	type MessageActionRowComponentBuilder
} from 'discord.js';
import type { Translate, TranslationKey } from '../../../core/i18n.js';
import { dayOf, dueDay } from '../domain/dates.js';
import { isOverdue } from '../domain/sorting.js';
import { STATUSES, type Status, type Task } from '../domain/task.js';
import { clip } from '../drafts.js';
import { escapeText, fitted, staleText } from './board.js';
import { assigneeName, longDay, type ConfirmationContext } from './confirmation.js';
import { textMessage, type TaskMessage } from './message.js';

/* Ces places, additionnées, restent sous les 6000 caractères d'un encadré. */
const TITLE_MAX = 200;
const TITLE_ROOM = 256;
const DESCRIPTION_ROOM = 2100;
const FIELD_ROOM = 800;
const NAME_MAX = 80;
/** Ce que l'adaptateur lit d'une description, à un caractère coupé près. */
const DESCRIPTION_READ = 999;
/** Limite de Discord pour l'adresse d'un bouton. */
const URL_MAX = 512;

export interface CardContext extends ConfirmationContext {
	readonly now: Date;
	/** Les tâches que le cache connaît, pour les nommer. */
	readonly find: (id: string) => Task | undefined;
	/** L'heure des données, quand Notion ne répond pas. */
	readonly stale?: Date;
	/** `undefined` : Notion ne l'a pas donnée. */
	readonly description: string | undefined;
}

const PARIS_TIME = new Intl.DateTimeFormat('fr-FR', {
	hour: '2-digit',
	minute: '2-digit',
	timeZone: 'Europe/Paris'
});

const title = (task: Task, t: Translate, max = TITLE_MAX, room = TITLE_ROOM): string =>
	task.title.trim() === '' ? t('tasks:board.untitled') : fitted(task.title, max, room);

/** Le jour, et l'heure à Paris s'il y en a une. */
function moment(value: string, t: Translate): string {
	const date = longDay(dueDay(value));
	const local = /T(\d{2}:\d{2})[\d:.]*$/.exec(value)?.[1];
	if (!value.includes('T')) {
		return date;
	}
	return t('tasks:card.at', { date, time: local ?? PARIS_TIME.format(new Date(value)) });
}

function due(task: Task, now: Date, t: Translate): string {
	if (!task.due) {
		return t('tasks:card.noDue');
	}
	const { start, end } = task.due;
	const date =
		end === undefined
			? moment(start, t)
			: t('tasks:card.period', { start: moment(start, t), end: moment(end, t) });
	return isOverdue(task, dayOf(now)) ? t('tasks:card.overdue', { date }) : date;
}

/** Ceux qui tiennent dans un champ, puis le nombre des autres, `hidden` compris. */
function listed(
	items: readonly string[],
	{ separator, hidden = 0 }: { separator: string; hidden?: number },
	t: Translate
): string {
	const shown: string[] = [];
	for (const item of items) {
		if ([...shown, item].join(separator).length > FIELD_ROOM) {
			break;
		}
		shown.push(item);
	}
	const others = items.length - shown.length + hidden;
	const rest = others > 0 ? [t('tasks:board.others', { count: others })] : [];
	return [shown.join(separator), ...rest].filter(Boolean).join('\n');
}

/** Les tâches liées par leur titre ; sans aucun titre connu, leur nombre. */
function related(ids: readonly string[], context: CardContext, t: Translate): string {
	const known = ids.flatMap((id) => context.find(id) ?? []);
	if (known.length === 0) {
		return t('tasks:card.count', { count: ids.length });
	}
	const lines = known.map((task) => `• ${title(task, t, NAME_MAX, 2 * NAME_MAX)}`);
	return listed(lines, { separator: '\n', hidden: ids.length - known.length }, t);
}

function fields(task: Task, context: CardContext, t: Translate): APIEmbedField[] {
	const assignees = task.assigneeIds.map((id) => assigneeName(id, context, t));
	const poles = task.poleIds.map((id) => {
		const pole = context.poles.find((one) => one.id === id);
		return pole ? fitted(pole.name, NAME_MAX, 2 * NAME_MAX) : t('tasks:board.unknownName');
	});
	const priority = task.priority && t(`tasks:form.priority.${task.priority}`);
	const field = (name: TranslationKey, value: string, inline = false) => ({
		name: t(name),
		value,
		inline
	});
	const names = { separator: ', ' };
	return [
		field('tasks:card.status', task.status, true),
		field('tasks:card.priority', priority ?? t('tasks:card.noPriority'), true),
		field('tasks:card.due', due(task, context.now, t)),
		field('tasks:card.assignees', listed(assignees, names, t) || t('tasks:card.nobody')),
		field('tasks:card.pole', listed(poles, names, t) || t('tasks:card.noPole')),
		...(task.parentId === undefined
			? []
			: [field('tasks:card.parent', related([task.parentId], context, t))]),
		...(task.subtaskIds.length === 0
			? []
			: [field('tasks:card.subtasks', related(task.subtaskIds, context, t))]),
		...(task.blockedByIds.length === 0
			? []
			: [field('tasks:card.blockedBy', related(task.blockedByIds, context, t))])
	];
}

/** Échappé, sans titre ni liste en début de ligne, et coupé en le disant. */
function description(text: string | undefined, t: Translate): string {
	if (text === undefined) {
		return t('tasks:card.noDescription');
	}
	const escaped = escapeText(text.trim()).replace(/^(\s*)([#+-])/gm, '$1\\$2');
	const cut = text.length >= DESCRIPTION_READ || escaped.length > DESCRIPTION_ROOM;
	const kept = clip(escaped, DESCRIPTION_ROOM).replace(/\\+$/, '');
	return cut ? `${kept}\n${t('tasks:card.more')}` : kept;
}

/** Seulement une adresse https de Notion. */
export function notionUrl(url: string): string | undefined {
	if (!URL.canParse(url) || url.length > URL_MAX) {
		return undefined;
	}
	const { protocol, hostname } = new URL(url);
	const notion = ['notion.so', 'notion.com'].some(
		(domain) => hostname === domain || hostname.endsWith(`.${domain}`)
	);
	return protocol === 'https:' && notion ? url : undefined;
}

type Row = ActionRowBuilder<MessageActionRowComponentBuilder>;

const row = (...components: MessageActionRowComponentBuilder[]): Row =>
	new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(components);

const button = (customId: string, label: string, style = ButtonStyle.Secondary) =>
	new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(style);

function actions(task: Task, t: Translate): Row[] {
	const status = (to: Status, label: TranslationKey, style?: ButtonStyle) =>
		button(`tasks:status:${task.id}:${to}`, t(label), style).setDisabled(task.status === to);
	const options = STATUSES.map((one) =>
		new StringSelectMenuOptionBuilder()
			.setLabel(one)
			.setValue(one)
			.setDefault(one === task.status)
	);
	return [
		row(
			status('En cours', 'tasks:card.inProgress', ButtonStyle.Primary),
			status('En attente', 'tasks:card.waiting'),
			status('Terminée', 'tasks:card.done', ButtonStyle.Success),
			button(`tasks:modify:${task.id}`, t('tasks:card.modify')),
			status('Annulée', 'tasks:card.cancel', ButtonStyle.Danger)
		),
		row(
			new StringSelectMenuBuilder()
				.setCustomId(`tasks:status:${task.id}`)
				.setPlaceholder(t('tasks:card.statusMenu'))
				.addOptions(options)
		)
	];
}

/** Une tâche archivée n'a plus d'action : elle se rouvre dans Notion. */
export function renderCard(task: Task, context: CardContext, t: Translate): TaskMessage {
	const embed = new EmbedBuilder().setTitle(title(task, t)).addFields(fields(task, context, t));
	const text = description(context.description, t);
	if (text !== '') {
		embed.setDescription(text);
	}
	if (context.stale) {
		embed.setFooter({ text: staleText(context.stale, t) });
	}
	const archived = task.status === 'Archivée';
	const url = notionUrl(task.url);
	const link = url && new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(url);
	return {
		content: archived ? t('tasks:card.archived') : '',
		embeds: [embed],
		components: [
			...(archived ? [] : actions(task, t)),
			...(link ? [row(link.setLabel(t('tasks:card.open')))] : [])
		],
		allowedMentions: { parse: [] }
	};
}

export function cancelQuestion(task: Task, t: Translate): TaskMessage {
	const message = textMessage(t('tasks:cancel.question', { title: title(task, t) }));
	message.components = [
		row(
			// Le statut du moment : s'il change avant la réponse, rien ne sera annulé.
			button(
				`tasks:cancel:${task.id}:yes:${task.status}`,
				t('tasks:cancel.yes'),
				ButtonStyle.Danger
			),
			button(`tasks:cancel:${task.id}:no`, t('tasks:cancel.no'))
		)
	];
	return message;
}
