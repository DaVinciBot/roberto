/* Le choix du pôle d'une tâche créée sans pôle. */

import type { AnySelectMenuInteraction } from 'discord.js';
import {
	defineComponent,
	type ComponentDefinition,
	type InteractionContext
} from '../../../../discord/definitions.js';
import { replyPrivately } from '../../../../discord/replies.js';
import type { CreationDeps } from '../../creation.js';
import { TaskGoneError } from '../../service.js';
import { confirmation } from '../../views/confirmation.js';

async function execute(
	{ cache, accounts, service }: CreationDeps,
	interaction: AnySelectMenuInteraction,
	pageId: string,
	{ t }: InteractionContext
): Promise<void> {
	// L'identifiant et le choix viennent de Discord : le cache les confirme.
	const task = cache.get(pageId);
	const pole = cache.poles().find(({ id }) => id === interaction.values[0]);
	if (!task || !pole) {
		await replyPrivately(interaction, t(task ? 'tasks:pole.unknown' : 'tasks:pole.gone'));
		return;
	}
	await interaction.deferUpdate();
	let updated;
	try {
		// Calculé sur la tâche relue : un pôle ajouté entre-temps reste.
		updated = await service.update(interaction.user.id, pageId, ({ poleIds }) => ({
			poleIds: [...new Set([...poleIds, pole.id])]
		}));
	} catch (error) {
		if (!(error instanceof TaskGoneError)) {
			throw error;
		}
		await replyPrivately(interaction, t('tasks:pole.gone'));
		return;
	}
	const context = { accounts, members: cache.members(), poles: cache.poles() };
	await interaction.editReply({
		...confirmation(updated, context, t),
		allowedMentions: { parse: [] }
	});
}

export function createPoleMenu(deps: CreationDeps): ComponentDefinition {
	return defineComponent({
		kind: 'menu',
		action: 'pole',
		description: "Donne un pôle à une tâche qui n'en a pas",
		access: { anyOf: ['bureau'] },
		botPermissions: {},
		intents: {},
		execute: (interaction, pageId, ctx) => execute(deps, interaction, pageId, ctx)
	});
}
