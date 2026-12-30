/* « Réessayer » : rouvrir le formulaire avec la saisie gardée. */

import { defineComponent, type ComponentDefinition } from '../../../../discord/definitions.js';
import { replyPrivately } from '../../../../discord/replies.js';
import type { CreationDeps } from '../../creation.js';
import { createForm, editForm } from '../../views/forms.js';

export function createRetryButton({ drafts, cache }: CreationDeps): ComponentDefinition {
	return defineComponent({
		kind: 'button',
		action: 'retry',
		description: 'Rouvre une saisie refusée ou restée sans réponse',
		access: { anyOf: ['bureau'] },
		botPermissions: {},
		intents: {},
		async execute(interaction, key, { t }) {
			// Lu sans être consommé : un formulaire refermé sans envoi se rouvre.
			const draft = drafts.read(interaction.user.id, key);
			if (!draft) {
				await replyPrivately(interaction, t('tasks:create.gone'));
				return;
			}
			const form =
				draft.taskId === undefined
					? createForm(key, draft, t)
					: editForm(key, draft, cache.poles(), t);
			await interaction.showModal(form);
		}
	});
}
