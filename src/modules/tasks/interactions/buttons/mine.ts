/* « Mes tâches » sur un tableau. */

import { defineComponent, type ComponentDefinition } from '../../../../discord/definitions.js';
import { replyList, type ConsultationDeps } from '../../consultation.js';

export function createMineButton(deps: ConsultationDeps): ComponentDefinition {
	return defineComponent({
		kind: 'button',
		action: 'mine',
		description: 'Montre ses propres tâches ouvertes depuis un tableau',
		access: { anyOf: ['bureau'] },
		botPermissions: {},
		intents: {},
		execute: (interaction, _argument, { t }) =>
			replyList(deps, interaction, { person: interaction.user.id, overdue: false }, t)
	});
}
