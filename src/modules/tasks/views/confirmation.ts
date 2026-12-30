/* La confirmation, privée, d'une tâche créée. */

import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	StringSelectMenuBuilder,
	StringSelectMenuOptionBuilder,
	userMention,
	type MessageActionRowComponentBuilder
} from 'discord.js';
import type { Translate, TranslationKey } from '../../../core/i18n.js';
import type { Accounts } from '../accounts.js';
import { deadlineDay } from '../domain/dates.js';
import type { Day, Task } from '../domain/task.js';
import { clip, LIMITS } from '../drafts.js';
import type { Named } from '../store.js';
import { escapeText } from './board.js';

const LONG_DAY = new Intl.DateTimeFormat('fr-FR', {
	weekday: 'long',
	day: 'numeric',
	month: 'long',
	year: 'numeric',
	timeZone: 'UTC'
});

/** Le jour en toutes lettres : « vendredi 25 décembre 2026 ». */
export const longDay = (day: Day): string => LONG_DAY.format(new Date(`${day}T12:00:00Z`));

export interface ConfirmationContext {
	readonly accounts: Pick<Accounts, 'discordIdOf'>;
	readonly members: readonly Named[];
	readonly poles: readonly Named[];
}

export interface Confirmation {
	readonly content: string;
	readonly components: ActionRowBuilder<MessageActionRowComponentBuilder>[];
}

export function assigneeName(
	notionId: string,
	context: Pick<ConfirmationContext, 'accounts' | 'members'>,
	t: Translate
): string {
	const discordId = context.accounts.discordIdOf(notionId);
	if (discordId !== undefined) {
		return userMention(discordId);
	}
	const member = context.members.find(({ id }) => id === notionId);
	return member ? escapeText(member.name) : t('tasks:board.unknownName');
}

function lines(task: Task, context: ConfirmationContext, t: Translate): string[] {
	const assignees = task.assigneeIds.map((id) => assigneeName(id, context, t)).join(', ');
	const poles = context.poles
		.filter(({ id }) => task.poleIds.includes(id))
		.map(({ name }) => escapeText(name))
		.join(', ');
	const priority = task.priority && t(`tasks:form.priority.${task.priority}`);
	return [
		t('tasks:create.done', { title: escapeText(task.title) }),
		task.due
			? t('tasks:create.due', { date: longDay(deadlineDay(task.due)) })
			: t('tasks:create.noDue'),
		assignees ? t('tasks:create.assignees', { names: assignees }) : t('tasks:create.nobody'),
		poles ? t('tasks:create.pole', { names: poles }) : t('tasks:create.noPole'),
		priority ? t('tasks:create.priority', { priority }) : t('tasks:create.noPriority')
	];
}

function buttons(taskId: string, t: Translate): ActionRowBuilder<MessageActionRowComponentBuilder> {
	const button = (action: string, label: TranslationKey) =>
		new ButtonBuilder()
			.setCustomId(`tasks:${action}:${taskId}`)
			.setLabel(t(label))
			.setStyle(ButtonStyle.Secondary);
	return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
		button('card', 'tasks:create.open'),
		button('modify', 'tasks:create.modify')
	);
}

function poleMenu(
	taskId: string,
	poles: readonly Named[],
	t: Translate
): ActionRowBuilder<MessageActionRowComponentBuilder> {
	const options = poles
		.slice(0, LIMITS.poles)
		.map(({ id, name }) =>
			new StringSelectMenuOptionBuilder().setLabel(clip(name, 100) || id).setValue(id)
		);
	return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
		new StringSelectMenuBuilder()
			.setCustomId(`tasks:pole:${taskId}`)
			.setPlaceholder(t('tasks:create.choosePole'))
			.addOptions(options)
	);
}

/** Sans pôle, un menu propose d'en choisir un, sans l'imposer. */
export function confirmation(task: Task, context: ConfirmationContext, t: Translate): Confirmation {
	const text = lines(task, context, t);
	const poles = [...context.poles].sort((one, other) => one.name.localeCompare(other.name, 'fr'));
	const offered = task.poleIds.length === 0 && poles.length > 0;
	if (offered && poles.length > LIMITS.poles) {
		text.push(t('tasks:create.morePoles'));
	}
	return {
		content: text.join('\n'),
		components: [...(offered ? [poleMenu(task.id, poles, t)] : []), buttons(task.id, t)]
	};
}
