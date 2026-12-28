/* Le menu des dix statuts. « Annulée » passe d'abord par une question. */

import type { AnySelectMenuInteraction } from 'discord.js';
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
	interaction: AnySelectMenuInteraction,
	pageId: string,
	ctx: InteractionContext
): Promise<void> {
	const status = STATUSES.find((one) => one === interaction.values[0]);
	const task = await findTask(deps, interaction, pageId, ctx.t);
	if (!task) {
		return;
	}
	if (status === undefined) {
		await replyPrivately(interaction, ctx.t('tasks:card.badStatus'));
		return;
	}
	if (status !== 'Annulée') {
		await changeStatus(deps, interaction, { taskId: task.id, status }, ctx);
		return;
	}
	await interaction.update(cancelQuestion(task, ctx.t));
}

export function createStatusMenu(deps: ConsultationDeps): ComponentDefinition {
	return defineComponent({
		kind: 'menu',
		action: 'status',
		description: "Donne à une tâche l'un des dix statuts",
		access: { anyOf: ['bureau'] },
		botPermissions: {},
		intents: {},
		execute: (interaction, pageId, ctx) => execute(deps, interaction, pageId, ctx)
	});
}
