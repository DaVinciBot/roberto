/* Les formulaires de création et de modification d'une tâche, et leur lecture. */

import {
	LabelBuilder,
	ModalBuilder,
	StringSelectMenuBuilder,
	StringSelectMenuOptionBuilder,
	TextInputBuilder,
	TextInputStyle,
	UserSelectMenuBuilder,
	type ModalSubmitInteraction
} from 'discord.js';
import type { Translate, TranslationKey } from '../../../core/i18n.js';
import { PRIORITIES, type Priority } from '../domain/task.js';
import { clip, LIMITS, type Draft } from '../drafts.js';
import type { Named } from '../store.js';

/** Actions des formulaires, dans l'identifiant `tasks:<action>:<clé du brouillon>`. */
export const CREATE_FORM = 'create';
export const EDIT_FORM = 'edit';

/** Longueur de la saisie d'échéance : bien au-delà de ce qui est compris. */
const MAX_DUE = 100;
/** Limite de Discord pour le libellé d'une option. */
const MAX_OPTION = 100;

function label(t: Translate, name: TranslationKey, hint?: TranslationKey): LabelBuilder {
	const built = new LabelBuilder().setLabel(t(name));
	return hint === undefined ? built : built.setDescription(t(hint));
}

interface TextSettings {
	readonly id: string;
	readonly value: string;
	readonly max: number;
	readonly required?: boolean;
	readonly style?: TextInputStyle;
}

function textInput(settings: TextSettings): TextInputBuilder {
	const { id, value, max, required = false, style = TextInputStyle.Short } = settings;
	const input = new TextInputBuilder()
		.setCustomId(id)
		.setStyle(style)
		.setMaxLength(max)
		.setRequired(required);
	return value === '' ? input : input.setValue(clip(value, max));
}

function titleField(draft: Draft, t: Translate): LabelBuilder {
	// Réécrit, le titre remplace l'original : l'avertissement n'a plus lieu d'être.
	const cut = draft.titleCut && draft.title === draft.original?.title;
	const hint = cut ? 'tasks:form.title.cut' : undefined;
	return label(t, 'tasks:form.title.label', hint).setTextInputComponent(
		textInput({ id: 'title', value: draft.title, max: LIMITS.title, required: true })
	);
}

function descriptionField(draft: Draft, t: Translate): LabelBuilder {
	return label(
		t,
		'tasks:form.description.label',
		'tasks:form.description.hint'
	).setTextInputComponent(
		textInput({
			id: 'description',
			value: draft.description ?? '',
			max: LIMITS.description,
			style: TextInputStyle.Paragraph
		})
	);
}

/* Dans un formulaire, un menu est obligatoire par défaut : `required: false` partout. */
function assigneesField(draft: Draft, t: Translate): LabelBuilder {
	const hint = draft.keptAssigneeIds?.length
		? 'tasks:form.assignees.kept'
		: 'tasks:form.assignees.hint';
	const select = new UserSelectMenuBuilder()
		.setCustomId('assignees')
		.setRequired(false)
		.setMinValues(0)
		.setMaxValues(LIMITS.assignees);
	const chosen = draft.assigneeDiscordIds.slice(0, LIMITS.assignees);
	if (chosen.length > 0) {
		select.setDefaultUsers(chosen);
	}
	return label(t, 'tasks:form.assignees.label', hint).setUserSelectMenuComponent(select);
}

function dueField(draft: Draft, t: Translate): LabelBuilder {
	return label(t, 'tasks:form.due.label', 'tasks:form.due.hint').setTextInputComponent(
		textInput({ id: 'due', value: draft.dueText, max: MAX_DUE })
	);
}

function priorityField(draft: Draft, t: Translate): LabelBuilder {
	const options = PRIORITIES.map((priority) =>
		new StringSelectMenuOptionBuilder()
			.setLabel(t(`tasks:form.priority.${priority}`))
			.setValue(priority)
			.setDefault(priority === draft.priority)
	);
	return label(t, 'tasks:form.priority.label').setStringSelectMenuComponent(
		new StringSelectMenuBuilder()
			.setCustomId('priority')
			.setRequired(false)
			.setMinValues(0)
			.setMaxValues(1)
			.addOptions(options)
	);
}

/** Les pôles choisis d'abord, puis les autres ; les pôles mis à part n'y sont pas. */
function offeredPoles(draft: Draft, poles: readonly Named[]): readonly Named[] {
	const kept = new Set(draft.keptPoleIds);
	const chosen = new Set(draft.poleIds);
	const offered = poles.filter(({ id }) => !kept.has(id));
	return [
		...offered.filter(({ id }) => chosen.has(id)),
		...offered.filter(({ id }) => !chosen.has(id))
	].slice(0, LIMITS.poles);
}

/*
 * Un pôle choisi peut avoir quitté la liste depuis l'ouverture précédente. L'envoi ne
 * dit pas ce que le menu proposait : son identifiant le note, un bit par pôle choisi absent.
 */
function poleFieldId(draft: Draft, offered: readonly Named[]): string {
	const ids = new Set(offered.map(({ id }) => id));
	const missing = draft.poleIds.reduce(
		(mask, id, index) => (ids.has(id) ? mask : mask | (1 << index)),
		0
	);
	return missing === 0 ? 'pole' : `pole:${missing.toString(36)}`;
}

/** Les pôles du champ envoyé : les choisis, et à part ceux qu'il ne proposait pas. */
function readPoles(
	interaction: ModalSubmitInteraction,
	previous: Draft
): Pick<Draft, 'poleIds' | 'keptPoleIds'> {
	const id = interaction.fields.fields.findKey((_, key) => /^pole(:|$)/.test(key));
	const chosen = id === undefined ? undefined : selected(interaction, id);
	if (id === undefined || chosen === undefined) {
		return { poleIds: previous.poleIds };
	}
	const mask = Number.parseInt(id.split(':')[1] ?? '0', 36);
	const missing = previous.poleIds.filter((_, index) => mask & (1 << index));
	return {
		poleIds: [...chosen],
		...(missing.length > 0 && {
			keptPoleIds: [...new Set([...(previous.keptPoleIds ?? []), ...missing])]
		})
	};
}

/** Aucun champ sans pôle à proposer : Discord refuse un menu vide. */
function poleFields(draft: Draft, poles: readonly Named[], t: Translate): LabelBuilder[] {
	const offered = offeredPoles(draft, poles);
	if (offered.length === 0) {
		return [];
	}
	const options = offered.map(({ id, name }) =>
		new StringSelectMenuOptionBuilder()
			.setLabel(clip(name, MAX_OPTION) || id)
			.setValue(id)
			.setDefault(draft.poleIds.includes(id))
	);
	const hint = draft.keptPoleIds?.length ? 'tasks:form.pole.kept' : undefined;
	const select = new StringSelectMenuBuilder()
		.setCustomId(poleFieldId(draft, offered))
		.setRequired(false)
		.setMinValues(0)
		.setMaxValues(options.length)
		.addOptions(options);
	return [label(t, 'tasks:form.pole.label', hint).setStringSelectMenuComponent(select)];
}

export function createForm(key: string, draft: Draft, t: Translate): ModalBuilder {
	return new ModalBuilder()
		.setCustomId(`tasks:${CREATE_FORM}:${key}`)
		.setTitle(t('tasks:form.create'))
		.addLabelComponents(
			titleField(draft, t),
			descriptionField(draft, t),
			assigneesField(draft, t),
			dueField(draft, t),
			priorityField(draft, t)
		);
}

export function editForm(
	key: string,
	draft: Draft,
	poles: readonly Named[],
	t: Translate
): ModalBuilder {
	return new ModalBuilder()
		.setCustomId(`tasks:${EDIT_FORM}:${key}`)
		.setTitle(t('tasks:form.edit'))
		.addLabelComponents(
			titleField(draft, t),
			assigneesField(draft, t),
			dueField(draft, t),
			priorityField(draft, t),
			...poleFields(draft, poles, t)
		);
}

const isPriority = (value: string | undefined): value is Priority =>
	PRIORITIES.some((priority) => priority === value);

/** Les identifiants choisis dans un menu, ou rien si le formulaire ne l'avait pas. */
function selected({ fields }: ModalSubmitInteraction, id: string): readonly string[] | undefined {
	const field = fields.fields.get(id);
	return field && 'values' in field ? field.values : undefined;
}

/** La saisie, complétée par ce que le formulaire ne montrait pas. */
export function readForm(interaction: ModalSubmitInteraction, previous: Draft): Draft {
	const { fields } = interaction;
	const text = (id: string): string => fields.getTextInputValue(id).trim();
	const { priority: _priority, description: before, ...rest } = previous;
	const hasDescription = fields.fields.has('description');
	const description = hasDescription ? text('description') : before;
	const priority = selected(interaction, 'priority')?.[0];
	return {
		...rest,
		title: text('title'),
		...(description !== undefined && description !== '' && { description }),
		assigneeDiscordIds: [...(selected(interaction, 'assignees') ?? previous.assigneeDiscordIds)],
		dueText: text('due'),
		...(isPriority(priority) && { priority }),
		...readPoles(interaction, previous)
	};
}
