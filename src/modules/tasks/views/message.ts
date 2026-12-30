/* La forme des réponses privées de la consultation, envoyées ou mises à jour. */

import type { ActionRowBuilder, EmbedBuilder, MessageActionRowComponentBuilder } from 'discord.js';

export interface TaskMessage {
	/** Vide pour effacer le texte d'un message mis à jour. */
	content: string;
	embeds: EmbedBuilder[];
	components: ActionRowBuilder<MessageActionRowComponentBuilder>[];
	allowedMentions: { parse: [] };
}

export const textMessage = (content: string): TaskMessage => ({
	content,
	embeds: [],
	components: [],
	allowedMentions: { parse: [] }
});
