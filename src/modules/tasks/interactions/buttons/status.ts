/* Les boutons de statut de la fiche. « Annulée » passe d'abord par une question. */

import type { ButtonInteraction } from 'discord.js';
import {
	defineComponent,
	type ComponentDefinition,
	type InteractionContext
} from '../../../../discord/definitions.js';
import { replyPrivately } from '../../../../discord/replies.js';
import { changeStatus, findTask, type ConsultationDeps } from '../../consultation.js';
import { STATUSES } from '../../domain/task.js';
import { cancelQuestion } from '../../views/card.js';

async function execute(
	deps: ConsultationDeps,
	interaction: ButtonInteraction,
	argument: string,
	ctx: InteractionContext
): Promise<void> {
	const split = argument.lastIndexOf(':');
	const status = STATUSES.find((one) => one === argument.slice(split + 1));
	const task = await findTask(deps, interaction, argument.slice(0, split), ctx.t);
	if (!task) {
		return;
	}
	if (status === undefined) {
		await replyPrivately(interaction, ctx.t('tasks:card.badStatus'));
	} else if (status === 'Annulée') {
		await interaction.update(cancelQuestion(task, ctx.t));
	} else {
		await changeStatus(deps, interaction, { taskId: task.id, status }, ctx);
	}
}

export function createStatusButton(deps: ConsultationDeps): ComponentDefinition {
	return defineComponent({
		kind: 'button',
		action: 'status',
		description: "Change le statut d'une tâche depuis sa fiche",
		access: { anyOf: ['bureau'] },
		botPermissions: {},
		intents: {},
		execute: (interaction, argument, ctx) => execute(deps, interaction, argument, ctx)
	});
}
