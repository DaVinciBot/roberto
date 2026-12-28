/* Le choix d'une tâche dans une liste : sa fiche, sans remplacer la liste. */

import { defineComponent, type ComponentDefinition } from '../../../../discord/definitions.js';
import { openCard, type ConsultationDeps } from '../../consultation.js';

export function createPickMenu(deps: ConsultationDeps): ComponentDefinition {
	return defineComponent({
		kind: 'menu',
		action: 'pick',
		description: "Ouvre la fiche d'une tâche choisie dans une liste",
		access: { anyOf: ['bureau'] },
		botPermissions: {},
		intents: {},
		execute: (interaction, _argument, ctx) =>
			openCard(deps, interaction, interaction.values[0] ?? '', ctx)
	});
}
