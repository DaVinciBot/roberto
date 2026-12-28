/* L'envoi du formulaire de création. */

import { MessageFlags, type ModalSubmitInteraction } from 'discord.js';
import {
	defineComponent,
	type ComponentDefinition,
	type InteractionContext
} from '../../../../discord/definitions.js';
import { createFromDraft, replyWithRetry, type CreationDeps } from '../../creation.js';
import type { Draft } from '../../drafts.js';
import { CREATE_FORM, readForm } from '../../views/forms.js';

const BLANK: Draft = { title: '', assigneeDiscordIds: [], dueText: '', poleIds: [] };

async function execute(
	deps: CreationDeps,
	interaction: ModalSubmitInteraction,
	key: string,
	{ t }: InteractionContext
): Promise<void> {
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	const previous = deps.drafts.take(interaction.user.id, key);
	const draft = { ...readForm(interaction, previous ?? BLANK), submitted: true };
	if (!previous) {
		// Rien n'est créé sans vérification : ce formulaire a peut-être déjà servi.
		await replyWithRetry(deps, interaction, { text: t('tasks:create.expiredForm'), draft }, t);
		return;
	}
	await createFromDraft(deps, interaction, draft, { t });
}

export function createCreateModal(deps: CreationDeps): ComponentDefinition {
	return defineComponent({
		kind: 'modal',
		action: CREATE_FORM,
		description: 'Crée la tâche saisie dans le formulaire',
		access: { anyOf: ['bureau'] },
		botPermissions: {},
		intents: {},
		execute: (interaction, key, ctx) => execute(deps, interaction, key, ctx)
	});
}
