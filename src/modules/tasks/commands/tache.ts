/* `/tache` : créer une tâche, le titre suffit. */

import {
	MessageFlags,
	type AutocompleteInteraction,
	type ChatInputCommandInteraction,
	type SlashCommandBuilder
} from 'discord.js';
import type { Translate } from '../../../core/i18n.js';
import {
	defineCommand,
	type CommandDefinition,
	type InteractionContext
} from '../../../discord/definitions.js';
import { createFromDraft, knownPoles, type CreationDeps } from '../creation.js';
import { dayOf, parseDueDate } from '../domain/dates.js';
import { PRIORITIES } from '../domain/task.js';
import { LIMITS, type Draft } from '../drafts.js';
import { namedChoices } from '../views/choices.js';
import { longDay } from '../views/confirmation.js';

/** Comme le formulaire : bien au-delà de ce qui est compris. */
const MAX_DUE = 100;

function build(builder: SlashCommandBuilder, t: Translate): void {
	builder
		.addStringOption((option) =>
			option
				.setName('titre')
				.setDescription(t('tasks:tache.titre'))
				.setRequired(true)
				.setMaxLength(LIMITS.title)
		)
		.addUserOption((option) => option.setName('assigne').setDescription(t('tasks:tache.assigne')))
		.addStringOption((option) =>
			option
				.setName('echeance')
				.setDescription(t('tasks:tache.echeance'))
				.setMaxLength(MAX_DUE)
				.setAutocomplete(true)
		)
		.addStringOption((option) =>
			option
				.setName('priorite')
				.setDescription(t('tasks:tache.priorite'))
				.addChoices(
					PRIORITIES.map((priority) => ({
						name: t(`tasks:form.priority.${priority}`),
						value: priority
					}))
				)
		)
		.addStringOption((option) =>
			option.setName('pole').setDescription(t('tasks:tache.pole')).setAutocomplete(true)
		);
}

/** Le pôle donné, sinon celui du tableau du salon. */
function draftOf(
	deps: CreationDeps,
	interaction: ChatInputCommandInteraction,
	given: string | null
): Draft {
	const { options, channelId } = interaction;
	const assignee = options.getUser('assigne');
	const priority = PRIORITIES.find((value) => value === options.getString('priorite'));
	return {
		title: options.getString('titre', true),
		assigneeDiscordIds: assignee ? [assignee.id] : [],
		dueText: options.getString('echeance') ?? '',
		poleIds: knownPoles(deps, given ?? deps.boards.poleOfChannel(channelId)),
		submitted: true,
		...(priority && { priority })
	};
}

async function execute(
	deps: CreationDeps,
	interaction: ChatInputCommandInteraction,
	{ t }: InteractionContext
): Promise<void> {
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	const given = interaction.options.getString('pole');
	const unknown = given !== null && knownPoles(deps, given).length === 0;
	await createFromDraft(deps, interaction, draftOf(deps, interaction, given), {
		t,
		...(unknown && { note: t('tasks:create.unknownGivenPole') })
	});
}

/** La date comprise, tant qu'on tape ; rien si elle ne l'est pas. */
async function autocomplete(deps: CreationDeps, interaction: AutocompleteInteraction) {
	const { name, value } = interaction.options.getFocused(true);
	if (name === 'pole') {
		await interaction.respond(namedChoices(deps.cache.poles(), value));
		return;
	}
	const day = parseDueDate(value, dayOf(deps.now()));
	await interaction.respond(day === undefined ? [] : [{ name: longDay(day), value: day }]);
}

export function createTacheCommand(deps: CreationDeps): CommandDefinition {
	return defineCommand({
		kind: 'slash',
		name: 'tache',
		description: 'Crée une tâche dans Notion',
		descriptionKey: 'tasks:tache.description',
		access: { anyOf: ['bureau'] },
		botPermissions: {},
		intents: {},
		build,
		execute: (interaction, ctx) => execute(deps, interaction, ctx),
		autocomplete: (interaction) => autocomplete(deps, interaction)
	});
}
