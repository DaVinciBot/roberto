/* `/tache` : le formulaire de création, vide, avec le pôle du tableau du salon. */

import { defineCommand, type CommandDefinition } from '../../../discord/definitions.js';
import { knownPoles, openForm, type CreationDeps } from '../creation.js';

export function createTacheCommand(deps: CreationDeps): CommandDefinition {
	return defineCommand({
		kind: 'slash',
		name: 'tache',
		description: 'Crée une tâche dans Notion',
		descriptionKey: 'tasks:tache.description',
		access: { anyOf: ['bureau'] },
		botPermissions: {},
		intents: {},
		execute: (interaction, { t }) =>
			openForm(
				deps,
				interaction,
				{
					title: '',
					assigneeDiscordIds: [],
					dueText: '',
					poleIds: knownPoles(deps, deps.boards.poleOfChannel(interaction.channelId))
				},
				t
			)
	});
}
