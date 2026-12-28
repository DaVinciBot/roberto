/* « Modifier » : le formulaire prérempli, en première réponse, tiré du cache. */

import type { ButtonInteraction } from 'discord.js';
import {
	defineComponent,
	type ComponentDefinition,
	type InteractionContext
} from '../../../../discord/definitions.js';
import { findTask, type ConsultationDeps } from '../../consultation.js';
import { editDraft } from '../../drafts.js';
import { editForm } from '../../views/forms.js';

async function execute(
	deps: ConsultationDeps,
	interaction: ButtonInteraction,
	pageId: string,
	{ t }: InteractionContext
): Promise<void> {
	const task = await findTask(deps, interaction, pageId, t);
	if (!task) {
		return;
	}
	const { drafts, cache, accounts } = deps;
	const draft = editDraft(task, cache.poles(), accounts);
	const key = drafts.save(interaction.user.id, draft);
	await interaction.showModal(editForm(key, draft, cache.poles(), t));
}

export function createModifyButton(deps: ConsultationDeps): ComponentDefinition {
	return defineComponent({
		kind: 'button',
		action: 'modify',
		description: "Ouvre le formulaire de modification d'une tâche",
		access: { anyOf: ['bureau'] },
		botPermissions: {},
		intents: {},
		execute: (interaction, pageId, ctx) => execute(deps, interaction, pageId, ctx)
	});
}
