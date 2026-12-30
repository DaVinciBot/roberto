/* « Ouvrir » et « Voir la fiche » : la fiche d'une tâche. */

import { defineComponent, type ComponentDefinition } from '../../../../discord/definitions.js';
import { openCard, type ConsultationDeps } from '../../consultation.js';

export function createCardButton(deps: ConsultationDeps): ComponentDefinition {
	return defineComponent({
		kind: 'button',
		action: 'card',
		description: "Ouvre la fiche privée d'une tâche",
		access: { anyOf: ['bureau'] },
		botPermissions: {},
		intents: {},
		execute: (interaction, pageId, ctx) => openCard(deps, interaction, pageId, ctx)
	});
}
