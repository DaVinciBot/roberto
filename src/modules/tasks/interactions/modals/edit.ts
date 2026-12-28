/*
 * L'envoi du formulaire de modification. Seul ce que la personne a changé est écrit,
 * reporté sur la tâche relue. La saisie n'est jamais journalisée.
 */

import { MessageFlags, type ModalSubmitInteraction } from 'discord.js';
import { describeError, TransientError } from '../../../../core/errors.js';
import {
	defineComponent,
	type ComponentDefinition,
	type InteractionContext
} from '../../../../discord/definitions.js';
import { replyPrivately } from '../../../../discord/replies.js';
import { cardButton, cardMessage, type ConsultationDeps } from '../../consultation.js';
import { refusal, replyWithRetry } from '../../creation.js';
import { effectiveChanges } from '../../domain/changes.js';
import { dayOf } from '../../domain/dates.js';
import { checkDraft, editChanges, type Draft } from '../../drafts.js';
import { TaskGoneError } from '../../service.js';
import type { NewTask } from '../../store.js';
import { EDIT_FORM, readForm } from '../../views/forms.js';

interface Request {
	readonly taskId: string;
	readonly draft: Draft;
	readonly checked: NewTask;
}

async function save(
	deps: ConsultationDeps,
	interaction: ModalSubmitInteraction,
	{ taskId, draft, checked }: Request,
	{ t, logger }: InteractionContext
): Promise<void> {
	const outcome = { unchanged: false };
	let task;
	try {
		task = await deps.service.update(interaction.user.id, taskId, (current) => {
			const changes = editChanges(draft, checked, current);
			outcome.unchanged = Object.keys(effectiveChanges(current, changes)).length === 0;
			return changes;
		});
	} catch (error) {
		if (error instanceof TaskGoneError) {
			await replyPrivately(interaction, t('tasks:card.gone'));
			return;
		}
		if (!(error instanceof TransientError)) {
			throw error;
		}
		logger.warn({ err: describeError(error) }, 'tâches : modification sans réponse de Notion');
		const text = t('tasks:edit.noAnswer');
		const extra = [cardButton(taskId, t)];
		await replyWithRetry(deps, interaction, { text, draft, extra }, t);
		return;
	}
	const message = await cardMessage(deps, task, t);
	const note = t(outcome.unchanged ? 'tasks:edit.unchanged' : 'tasks:edit.done');
	const content = [note, message.content].filter(Boolean).join('\n');
	await interaction.followUp({ ...message, content, flags: MessageFlags.Ephemeral });
}

async function execute(
	deps: ConsultationDeps,
	interaction: ModalSubmitInteraction,
	key: string,
	ctx: InteractionContext
): Promise<void> {
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	const previous = deps.drafts.take(interaction.user.id, key);
	const taskId = previous?.taskId;
	// Sans les valeurs montrées à l'ouverture, rien ne dit ce que la personne a changé.
	if (!previous || taskId === undefined) {
		await replyPrivately(interaction, ctx.t('tasks:edit.lost'));
		return;
	}
	const draft = readForm(interaction, previous);
	const checked = checkDraft(draft, deps.accounts, dayOf(deps.now()));
	if (!checked.ok) {
		const text = refusal(checked, ctx.t, 'tasks:edit.kept');
		await replyWithRetry(deps, interaction, { text, draft }, ctx.t);
		return;
	}
	await save(deps, interaction, { taskId, draft, checked: checked.task }, ctx);
}

export function createEditModal(deps: ConsultationDeps): ComponentDefinition {
	return defineComponent({
		kind: 'modal',
		action: EDIT_FORM,
		description: 'Enregistre les champs modifiés dans le formulaire',
		access: { anyOf: ['bureau'] },
		botPermissions: {},
		intents: {},
		execute: (interaction, key, ctx) => execute(deps, interaction, key, ctx)
	});
}
