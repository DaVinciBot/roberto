/*
 * L'envoi du formulaire de modification. Seul ce que la personne a changé est écrit,
 * reporté sur la tâche relue. La saisie n'est jamais journalisée.
 */

import { MessageFlags, type ModalSubmitInteraction } from 'discord.js';
import { DataError, TransientError } from '../../../../core/errors.js';
import type { Translate } from '../../../../core/i18n.js';
import {
	defineComponent,
	type ComponentDefinition,
	type InteractionContext
} from '../../../../discord/definitions.js';
import { replyPrivately, reportFailure } from '../../../../discord/replies.js';
import { cardButton, cardMessage, type ConsultationDeps } from '../../consultation.js';
import { refusal, replyWithRetry } from '../../creation.js';
import { effectiveChanges } from '../../domain/changes.js';
import { dayOf } from '../../domain/dates.js';
import { checkDraft, editChanges, type Draft } from '../../drafts.js';
import { TaskGoneError } from '../../service.js';
import type { NewTask } from '../../store.js';
import { escapeText } from '../../views/board.js';
import { EDIT_FORM, readForm } from '../../views/forms.js';

interface Request {
	readonly taskId: string;
	readonly draft: Draft;
	readonly checked: NewTask;
}

/** Dit pourquoi la modification n'est pas faite, et garde la saisie. */
async function replyUnsaved(
	deps: ConsultationDeps,
	interaction: ModalSubmitInteraction,
	{ error, request }: { error: unknown; request: Request },
	t: Translate
): Promise<void> {
	if (error instanceof TaskGoneError) {
		await replyPrivately(interaction, t('tasks:card.gone'));
		return;
	}
	const { taskId, draft } = request;
	const answer = (text: string): Promise<void> => {
		const extra = [cardButton(taskId, t)];
		return replyWithRetry(deps, interaction, { text, draft, extra }, t);
	};
	if (error instanceof TransientError) {
		const message = 'tâches : modification sans réponse de Notion';
		deps.outages.edit.failed(error, { message, userId: interaction.user.id });
		await answer(t('tasks:edit.noAnswer'));
		return;
	}
	if (!(error instanceof DataError)) {
		throw error;
	}
	await reportFailure(deps, { source: 'tasks/edit', error }, () => answer(t('tasks:edit.refused')));
}

async function save(
	deps: ConsultationDeps,
	interaction: ModalSubmitInteraction,
	request: Request,
	{ t }: InteractionContext
): Promise<void> {
	const { taskId, draft, checked } = request;
	const outcome = { unchanged: false };
	let task;
	try {
		task = await deps.service.update(interaction.user.id, taskId, (current) => {
			const changes = editChanges(draft, checked, current);
			outcome.unchanged = Object.keys(effectiveChanges(current, changes)).length === 0;
			return changes;
		});
	} catch (error) {
		await replyUnsaved(deps, interaction, { error, request }, t);
		return;
	}
	deps.outages.edit.ended();
	const message = await cardMessage(deps, task, t, { reread: true });
	const note = t(outcome.unchanged ? 'tasks:edit.unchanged' : 'tasks:edit.done');
	const content = [note, message.content].filter(Boolean).join('\n');
	await interaction.followUp({ ...message, content, flags: MessageFlags.Ephemeral });
}

/** La saisie ne sera pas rejouée : son titre et sa date sont rendus, à recopier. */
function lostText(interaction: ModalSubmitInteraction, t: Translate): string {
	const typed = (id: string): string => escapeText(interaction.fields.getTextInputValue(id).trim());
	const title = typed('title');
	const date = typed('due');
	return [
		t('tasks:edit.lost'),
		...(title ? [t('tasks:edit.typedTitle', { title })] : []),
		...(date ? [t('tasks:edit.typedDue', { date })] : [])
	].join('\n');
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
		await replyPrivately(interaction, lostText(interaction, ctx.t));
		return;
	}
	const draft = { ...readForm(interaction, previous), submitted: true };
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
