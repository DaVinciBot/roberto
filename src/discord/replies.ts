/* Réponses d'erreur, toujours privées, et signalement des échecs. */

import {
	MessageFlags,
	RESTJSONErrorCodes,
	type InteractionReplyOptions,
	type RepliableInteraction
} from 'discord.js';
import type { Alerter } from '../core/alerter.js';
import { describeError } from '../core/errors.js';
import type { Logger } from '../core/logger.js';
import { newReference } from '../core/reference.js';

/** Retire l'attente, sauf si elle a déjà disparu. Tout autre échec interdit de répondre. */
async function removePlaceholder(interaction: RepliableInteraction): Promise<void> {
	try {
		await interaction.deleteReply();
	} catch (error) {
		if (describeError(error).code !== RESTJSONErrorCodes.UnknownMessage) {
			throw error;
		}
	}
}

export async function replyPrivately(
	interaction: RepliableInteraction,
	content: string,
	components: NonNullable<InteractionReplyOptions['components']> = []
): Promise<void> {
	const message: InteractionReplyOptions = {
		content,
		...(components.length > 0 && { components }),
		flags: MessageFlags.Ephemeral,
		allowedMentions: { parse: [] }
	};
	if (!interaction.replied && !interaction.deferred) {
		await interaction.reply(message);
		return;
	}
	// Après une attente publique, Discord ignore `Ephemeral` au premier `followUp` :
	// il remplacerait l'attente, à la vue de tous. On la retire d'abord.
	if (!interaction.replied && interaction.ephemeral === false) {
		await removePlaceholder(interaction);
	}
	await interaction.followUp(message);
}

/**
 * Journalise, répond et alerte avec la même référence. Ne rejette jamais : la
 * réponse et l'alerte peuvent échouer chacune sans empêcher l'autre.
 */
export async function reportFailure(
	{ logger, alerter }: { logger: Logger; alerter: Alerter },
	{ source, error }: { source: string; error: unknown },
	answer: (reference: string) => Promise<unknown>
): Promise<void> {
	const reference = newReference();
	logger.error({ source, reference, error: describeError(error) }, 'interaction en échec');
	const attempts = await Promise.allSettled([
		Promise.resolve().then(() => answer(reference)),
		Promise.resolve().then(() => alerter.alert({ source, error, reference }))
	]);
	for (const attempt of attempts) {
		if (attempt.status === 'rejected') {
			const failure = describeError(attempt.reason);
			logger.warn({ source, reference, error: failure }, 'échec non signalé');
		}
	}
}
