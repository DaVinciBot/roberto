/*
 * De la saisie à la tâche, pour la commande, le formulaire et le message. La saisie
 * n'est jamais perdue : un refus ou un Notion muet la rendent avec « Réessayer ».
 * Son contenu ne va ni dans les journaux ni dans les alertes.
 */

import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	MessageFlags,
	userMention,
	type ButtonInteraction,
	type ChatInputCommandInteraction,
	type MessageContextMenuCommandInteraction,
	type ModalSubmitInteraction
} from 'discord.js';
import type { Alerter } from '../../core/alerter.js';
import { DataError, TransientError } from '../../core/errors.js';
import type { Translate, TranslationKey } from '../../core/i18n.js';
import type { Logger } from '../../core/logger.js';
import { replyPrivately, reportFailure } from '../../discord/replies.js';
import type { Accounts } from './accounts.js';
import type { Boards } from './boards.js';
import type { TaskCache } from './cache.js';
import { dayOf } from './domain/dates.js';
import { checkDraft, type Checked, type Draft, type Drafts } from './drafts.js';
import { CREATED_UNREADABLE, type TaskService } from './service.js';
import { confirmation } from './views/confirmation.js';
import { createForm } from './views/forms.js';
import type { Watch } from './watch.js';

export interface CreationDeps {
	readonly service: TaskService;
	readonly drafts: Drafts;
	readonly accounts: Accounts;
	readonly cache: Pick<TaskCache, 'get' | 'poles' | 'members'>;
	readonly boards: Pick<Boards, 'poleOfChannel'>;
	readonly alerter: Alerter;
	readonly logger: Logger;
	readonly now: () => Date;
	/** Notion muet pendant une action, ou pour une description. Ses refus alertent à part. */
	readonly outages: Readonly<Record<'create' | 'status' | 'edit', Pick<Watch, 'failed'>>> & {
		readonly description: Watch;
	};
}

type Answered = ChatInputCommandInteraction | ModalSubmitInteraction;

/** La liste d'un pôle, vide s'il n'existe pas ou plus. */
export function knownPoles({ cache }: CreationDeps, ...ids: (string | undefined)[]): string[] {
	return cache
		.poles()
		.map(({ id }) => id)
		.filter((id) => ids.includes(id));
}

/** Première réponse obligatoire : rien ne doit être attendu avant. */
export async function openForm(
	{ drafts }: CreationDeps,
	interaction: ButtonInteraction | MessageContextMenuCommandInteraction,
	draft: Draft,
	t: Translate
): Promise<void> {
	const key = drafts.save(interaction.user.id, draft);
	await interaction.showModal(createForm(key, draft, t));
}

/** Explique, et garde la saisie derrière le bouton « Réessayer ». */
export async function replyWithRetry(
	{ drafts }: Pick<CreationDeps, 'drafts'>,
	interaction: Answered,
	{ text, draft, extra = [] }: { text: string; draft: Draft; extra?: readonly ButtonBuilder[] },
	t: Translate
): Promise<void> {
	const retry = new ButtonBuilder()
		.setCustomId(`tasks:retry:${drafts.save(interaction.user.id, draft)}`)
		.setLabel(t('tasks:create.retry'))
		.setStyle(ButtonStyle.Primary);
	await replyPrivately(interaction, text, [
		new ActionRowBuilder<ButtonBuilder>().addComponents(retry, ...extra)
	]);
}

/** `kept` dit que rien n'a été fait et que la saisie est gardée. */
export function refusal(
	{ reason, unlinked }: Extract<Checked, { ok: false }>,
	t: Translate,
	kept: TranslationKey = 'tasks:create.kept'
): string {
	const members = unlinked.map(userMention).join(', ');
	return [
		...(reason === 'unlinked' ? [] : [t(`tasks:create.${reason}`)]),
		...(members ? [t('tasks:create.unlinked', { members })] : []),
		t(kept)
	].join('\n');
}

/**
 * Dit pourquoi la tâche n'est pas confirmée. La saisie est rendue, sauf si la page
 * existe déjà : la recréer ferait un doublon.
 */
async function replyUncreated(
	deps: CreationDeps,
	interaction: Answered,
	{ error, draft }: { error: unknown; draft: Draft },
	t: Translate
): Promise<void> {
	if (error instanceof TransientError) {
		const message = 'tâches : création sans réponse de Notion';
		deps.outages.create.failed(error, { message, userId: interaction.user.id });
		await replyWithRetry(deps, interaction, { text: t('tasks:create.noAnswer'), draft }, t);
		return;
	}
	if (!(error instanceof DataError)) {
		throw error;
	}
	const exists = error.code === CREATED_UNREADABLE;
	const answer = (): Promise<void> =>
		exists
			? replyPrivately(interaction, t('tasks:create.unreadable'))
			: replyWithRetry(deps, interaction, { text: t('tasks:create.refused'), draft }, t);
	// Comme le routeur pour une erreur imprévue : journal et alerte, sans contenu.
	await reportFailure(deps, { source: 'tasks/create', error }, answer);
}

/** L'interaction est déjà différée en privé. `note` complète la confirmation. */
export async function createFromDraft(
	deps: CreationDeps,
	interaction: Answered,
	draft: Draft,
	{ t, note }: { t: Translate; note?: string }
): Promise<void> {
	const { accounts, cache, service, now } = deps;
	const checked = checkDraft(draft, accounts, dayOf(now()));
	if (!checked.ok) {
		await replyWithRetry(deps, interaction, { text: refusal(checked, t), draft }, t);
		return;
	}
	const poleIds = knownPoles(deps, ...checked.task.poleIds);
	let task;
	try {
		// Jamais relancée seule : la tâche existe peut-être.
		task = await service.create(interaction.user.id, { ...checked.task, poleIds });
	} catch (error) {
		await replyUncreated(deps, interaction, { error, draft }, t);
		return;
	}
	const context = { accounts, members: cache.members(), poles: cache.poles() };
	const { content, components } = confirmation(task, context, t);
	await interaction.followUp({
		content: note === undefined ? content : `${content}\n${note}`,
		components,
		flags: MessageFlags.Ephemeral,
		allowedMentions: { parse: [] }
	});
}
