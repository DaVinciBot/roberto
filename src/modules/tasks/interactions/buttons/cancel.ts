/* La réponse à « Annuler la tâche ? » : annuler, ou revenir à la fiche. */

import type { ButtonInteraction } from 'discord.js';
import {
	defineComponent,
	type ComponentDefinition,
	type InteractionContext
} from '../../../../discord/definitions.js';
import { cardMessage, changeStatus, findTask, type ConsultationDeps } from '../../consultation.js';

async function execute(
	deps: ConsultationDeps,
	interaction: ButtonInteraction,
	argument: string,
	ctx: InteractionContext
): Promise<void> {
	const [pageId = '', answer, askedOn = ''] = argument.split(':');
	const task = await findTask(deps, interaction, pageId, ctx.t);
	if (!task) {
		return;
	}
	if (answer === 'yes') {
		const change = { taskId: task.id, status: 'Annulée', askedOn } as const;
		await changeStatus(deps, interaction, change, ctx);
		return;
	}
	await interaction.deferUpdate();
	await interaction.editReply(await cardMessage(deps, task, ctx.t));
}

export function createCancelButton(deps: ConsultationDeps): ComponentDefinition {
	return defineComponent({
		kind: 'button',
		action: 'cancel',
		description: 'Confirme ou abandonne le passage à « Annulée »',
		access: { anyOf: ['bureau'] },
		botPermissions: {},
		intents: {},
		execute: (interaction, argument, ctx) => execute(deps, interaction, argument, ctx)
	});
}
