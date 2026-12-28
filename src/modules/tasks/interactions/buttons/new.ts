/* « Nouvelle tâche » sur un tableau : le formulaire, avec le pôle du tableau. */

import { defineComponent, type ComponentDefinition } from '../../../../discord/definitions.js';
import { knownPoles, openForm, type CreationDeps } from '../../creation.js';

export function createNewButton(deps: CreationDeps): ComponentDefinition {
	return defineComponent({
		kind: 'button',
		action: 'new',
		description: "Ouvre le formulaire d'une tâche du pôle d'un tableau",
		access: { anyOf: ['bureau'] },
		botPermissions: {},
		intents: {},
		execute: (interaction, poleId, { t }) =>
			openForm(
				deps,
				interaction,
				{ title: '', assigneeDiscordIds: [], dueText: '', poleIds: knownPoles(deps, poleId) },
				t
			)
	});
}
