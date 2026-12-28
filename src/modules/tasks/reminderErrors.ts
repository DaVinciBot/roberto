/* Ce qu'un échec dit d'un message : sûrement pas créé, ou peut-être arrivé. */

import { DiscordAPIError, HTTPError } from 'discord.js';
import { describeError, TransientError } from '../../core/errors.js';

/**
 * Des pannes de réseau et de délai. Aucune ne prouve que rien n'est arrivé : `@discordjs/rest`
 * renvoie lui-même après `AbortError`, `ECONNRESET` ou un 5xx, et ne lève que le dernier échec.
 */
const NETWORK = new Set([
	'ECONNRESET',
	'ECONNREFUSED',
	'EPIPE',
	'ETIMEDOUT',
	'ENOTFOUND',
	'EAI_AGAIN',
	'ENETUNREACH',
	'EHOSTUNREACH',
	'UND_ERR_SOCKET',
	'UND_ERR_CONNECT_TIMEOUT',
	'UND_ERR_HEADERS_TIMEOUT',
	'UND_ERR_BODY_TIMEOUT'
]);

const statusOf = (error: unknown): number =>
	error instanceof DiscordAPIError || error instanceof HTTPError ? error.status : 0;

/** Seul un refus 4xx de Discord prouve que le message n'existe pas. */
export function isCertain(error: unknown): boolean {
	return error instanceof DiscordAPIError && error.status >= 400 && error.status < 500;
}

/** Vrai si réessayer suffit : rien à signaler. */
export function isPassing(error: unknown): boolean {
	const { name, code } = describeError(error);
	const status = statusOf(error);
	return (
		error instanceof TransientError ||
		status >= 500 ||
		status === 429 ||
		name === 'AbortError' ||
		name.startsWith('RateLimit') ||
		NETWORK.has(String(code))
	);
}
