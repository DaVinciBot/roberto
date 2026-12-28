/*
 * Les rappels et les avis d'assignation. En message privé, les liens vers Notion ; dans un
 * salon, que des personnes hors du bureau peuvent lire, ni lien ni description, comme le
 * tableau.
 */

import { EmbedBuilder, userMention, type MessageMentionOptions } from 'discord.js';
import type { Translate } from '../../../core/i18n.js';
import { addDays, dayOf, deadlineDay } from '../domain/dates.js';
import { isOverdue } from '../domain/sorting.js';
import type { Day, Task } from '../domain/task.js';
import { fitted } from './board.js';
import { notionUrl } from './card.js';

const SHOWN = 20;
/** Sous les 4096 caractères d'une description, avec la place du reste et de l'heure. */
const LINES_ROOM = 3800;
const TITLE_MAX = 80;

const SHORT_DAY = new Intl.DateTimeFormat('fr-FR', {
	weekday: 'short',
	day: 'numeric',
	month: 'short',
	timeZone: 'UTC'
});
const TIME = new Intl.DateTimeFormat('fr-FR', {
	hour: '2-digit',
	minute: '2-digit',
	timeZone: 'Europe/Paris'
});

export interface ReminderMessage {
	content: string;
	embeds: EmbedBuilder[];
	allowedMentions: MessageMentionOptions;
}

export interface Addressee {
	readonly discordId: string;
	readonly inChannel: boolean;
	readonly today: Day;
}

function when(task: Task, today: Day, t: Translate): string | undefined {
	const { due } = task;
	if (!due) {
		return undefined;
	}
	const deadline = deadlineDay(due);
	if (deadline === today) {
		return t('tasks:reminder.today');
	}
	if (deadline === addDays(today, 1)) {
		return t('tasks:reminder.tomorrow');
	}
	const date = SHORT_DAY.format(new Date(`${deadline}T12:00:00Z`));
	return isOverdue(task, today) ? t('tasks:board.overdue', { date }) : date;
}

/** Une adresse qui ne peut pas fermer le lien ni en ouvrir un autre. */
function linkable(url: string): string | undefined {
	return /[()[\]<>\s]/.test(url) ? undefined : notionUrl(url);
}

/** Une adresse dans un titre ne doit pas devenir un lien : Discord refuserait aussi le nôtre. */
function label({ title }: Task, t: Translate): string {
	return title.trim() === ''
		? t('tasks:board.untitled')
		: fitted(title, TITLE_MAX, 2 * TITLE_MAX).replaceAll('://', ':\u200b//');
}

function line(task: Task, { inChannel, today }: Addressee, t: Translate): string {
	const title = label(task, t);
	const url = inChannel ? undefined : linkable(task.url);
	const linked = url === undefined ? title : `[${title}](${url})`;
	const day = when(task, today, t);
	return day === undefined ? `• ${linked}` : `• ${linked} · ${day}`;
}

function message(
	to: Addressee,
	content: string,
	description: string,
	title?: string
): ReminderMessage {
	const embed = new EmbedBuilder().setDescription(description);
	if (title !== undefined) {
		embed.setTitle(title);
	}
	return {
		content,
		embeds: [embed],
		allowedMentions: to.inChannel ? { users: [to.discordId] } : { parse: [] }
	};
}

/** L'heure des données, avec le jour si ce n'est pas celui-ci. */
function staleLine(stale: Date, today: Day, t: Translate): string {
	const time = TIME.format(stale);
	const day = dayOf(stale);
	const shown = day === today ? time : `${SHORT_DAY.format(new Date(`${day}T12:00:00Z`))} ${time}`;
	return t('tasks:reminder.stale', { time: shown });
}

export interface Reminder {
	readonly tasks: readonly Task[];
	/** Au-delà des tâches données : celles qui ne sont que comptées. */
	readonly more: number;
	/** L'heure des données, quand Notion ne répond pas. */
	readonly stale: Date | undefined;
}

/** Autant de lignes que la place le permet, puis le nombre des autres. */
export function renderReminder(
	{ tasks, more, stale }: Reminder,
	to: Addressee,
	t: Translate
): ReminderMessage {
	const lines = stale ? [staleLine(stale, to.today, t)] : [];
	let shown = 0;
	let length = 0;
	for (const task of tasks.slice(0, SHOWN)) {
		const next = line(task, to, t);
		length += next.length + 1;
		if (length > LINES_ROOM) {
			break;
		}
		lines.push(next);
		shown += 1;
	}
	const others = tasks.length - shown + more;
	if (others > 0) {
		lines.push(t('tasks:reminder.others', { count: others }));
	}
	const content = to.inChannel
		? t('tasks:reminder.mention', { member: userMention(to.discordId) })
		: '';
	return message(to, content, lines.join('\n'), t('tasks:reminder.title'));
}

export function renderAssignment(task: Task, to: Addressee, t: Translate): ReminderMessage {
	return message(to, t('tasks:reminder.assigned'), line(task, to, t));
}
