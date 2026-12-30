/* « Ouvrir une tâche » sur un tableau : la liste privée du pôle. */

import { defineComponent, type ComponentDefinition } from '../../../../discord/definitions.js';
import { replyPrivately } from '../../../../discord/replies.js';
import { replyList, type ConsultationDeps } from '../../consultation.js';
import { knownPoles } from '../../creation.js';

export function createOpenButton(deps: ConsultationDeps): ComponentDefinition {
	return defineComponent({
		kind: 'button',
		action: 'open',
		description: "Propose les tâches ouvertes du pôle d'un tableau",
		access: { anyOf: ['bureau'] },
		botPermissions: {},
		intents: {},
		async execute(interaction, poleId, { t }) {
			if (knownPoles(deps, poleId).length === 0) {
				await replyPrivately(interaction, t('tasks:list.poleGone'));
				return;
			}
			await replyList(deps, interaction, { poleId, overdue: false }, t);
		}
	});
}
