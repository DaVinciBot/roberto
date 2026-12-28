/* Ce qu'un échec dit d'un message : sûrement pas créé, ou peut-être arrivé. */

import { DiscordAPIError } from 'discord.js';

/**
 * Seul un refus 4xx de Discord prouve que le message n'existe pas. Une panne de réseau ou de
 * délai ne prouve rien : `@discordjs/rest` renvoie lui-même, et ne lève que le dernier échec.
 */
export function isCertain(error: unknown): boolean {
	return error instanceof DiscordAPIError && error.status >= 400 && error.status < 500;
}
