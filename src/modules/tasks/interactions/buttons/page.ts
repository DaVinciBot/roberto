/* « Précédent » et « Suivant » d'une liste, avec ses filtres. */

import { defineComponent, type ComponentDefinition } from '../../../../discord/definitions.js';
import { listMessage, type ConsultationDeps } from '../../consultation.js';
import { readPageId } from '../../views/list.js';

export function createPageButton(deps: ConsultationDeps): ComponentDefinition {
	return defineComponent({
		kind: 'button',
		action: 'page',
		description: 'Change de page dans une liste de tâches',
		access: { anyOf: ['bureau'] },
		botPermissions: {},
		intents: {},
		async execute(interaction, argument, { t }) {
			const request = { ...readPageId(argument), viewerId: interaction.user.id };
			await interaction.update(listMessage(deps, request, t));
		}
	});
}
