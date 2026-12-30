/* `/taches` : la liste privée des tâches, les miennes ou, avec un filtre, celles de tous. */

import type {
	AutocompleteInteraction,
	ChatInputCommandInteraction,
	SlashCommandBuilder
} from 'discord.js';
import type { Translate } from '../../../core/i18n.js';
import {
	defineCommand,
	type CommandDefinition,
	type InteractionContext
} from '../../../discord/definitions.js';
import { replyPrivately } from '../../../discord/replies.js';
import { replyList, type ConsultationDeps } from '../consultation.js';
import { knownPoles } from '../creation.js';
import { STATUSES } from '../domain/task.js';
import type { Filters } from '../listing.js';
import { namedChoices } from '../views/choices.js';

function build(builder: SlashCommandBuilder, t: Translate): void {
	builder
		.addUserOption((option) =>
			option.setName('personne').setDescription(t('tasks:taches.personne'))
		)
		.addStringOption((option) =>
			option.setName('pole').setDescription(t('tasks:taches.pole')).setAutocomplete(true)
		)
		.addStringOption((option) =>
			option
				.setName('statut')
				.setDescription(t('tasks:taches.statut'))
				.addChoices(STATUSES.map((status) => ({ name: status, value: status })))
		)
		.addBooleanOption((option) =>
			option.setName('en-retard').setDescription(t('tasks:taches.enRetard'))
		);
}

async function execute(
	deps: ConsultationDeps,
	interaction: ChatInputCommandInteraction,
	{ t }: InteractionContext
): Promise<void> {
	const { options, user } = interaction;
	const poleId = options.getString('pole');
	if (poleId !== null && knownPoles(deps, poleId).length === 0) {
		await replyPrivately(interaction, t('tasks:tableau.unknownPole'));
		return;
	}
	const status = STATUSES.find((one) => one === options.getString('statut'));
	const overdue = options.getBoolean('en-retard') ?? false;
	// Un filtre sans `personne` vaut pour tout le monde, non assignées comprises : sinon le
	// bureau ne verrait nulle part une tâche sans assigné ni pôle.
	const filtered = poleId !== null || status !== undefined || overdue;
	const person = options.getUser('personne')?.id ?? (filtered ? undefined : user.id);
	const filters: Filters = {
		...(person !== undefined && { person }),
		...(poleId !== null && { poleId }),
		...(status && { status }),
		overdue
	};
	await replyList(deps, interaction, filters, t);
}

async function autocomplete({ cache }: ConsultationDeps, interaction: AutocompleteInteraction) {
	await interaction.respond(namedChoices(cache.poles(), interaction.options.getFocused()));
}

export function createTachesCommand(deps: ConsultationDeps): CommandDefinition {
	return defineCommand({
		kind: 'slash',
		name: 'taches',
		description: 'Liste les tâches, filtrées par personne, pôle, statut ou retard',
		descriptionKey: 'tasks:taches.description',
		access: { anyOf: ['bureau'] },
		botPermissions: {},
		intents: {},
		build,
		execute: (interaction, ctx) => execute(deps, interaction, ctx),
		autocomplete: (interaction) => autocomplete(deps, interaction)
	});
}
