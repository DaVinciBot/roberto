/*
 * Jamais deux fois : l'envoi est noté en base avant de partir, puis corrigé s'il échoue. Un
 * arrêt brutal entre les deux fait perdre ce rappel, mais ne le double pas. La mémoire sait ce
 * qui n'est pas parti et le réessaie, en espaçant les essais.
 */

import { DiscordAPIError, HTTPError } from 'discord.js';
import { describeError, TransientError } from '../../core/errors.js';
import type { Logger } from '../../core/logger.js';
import type { DestinationKey } from './domain/reminders.js';
import type { Day } from './domain/task.js';
import type { TasksRepository } from './repository.js';

const MINUTE_MS = 60_000;
/** Les passages ne tombent pas à la milliseconde près. */
const EARLY_MS = 5_000;
const MAX_DELAY_MINUTES = 15;
/** Discord ne reconnaît un « nonce » que quelques minutes. */
const NONCE_WINDOW_MS = 150_000;
const UNSURE_TRIES = 3;

/** Des coupures après lesquelles la requête a pu arriver. */
const CUT = new Set([
	'ECONNRESET',
	'EPIPE',
	'ETIMEDOUT',
	'UND_ERR_SOCKET',
	'UND_ERR_HEADERS_TIMEOUT',
	'UND_ERR_BODY_TIMEOUT'
]);
/** Des pannes de réseau avant l'envoi. */
const UNREACHED = new Set([
	'ECONNREFUSED',
	'ENOTFOUND',
	'EAI_AGAIN',
	'ENETUNREACH',
	'EHOSTUNREACH',
	'UND_ERR_CONNECT_TIMEOUT'
]);

const statusOf = (error: unknown): number | undefined =>
	error instanceof DiscordAPIError || error instanceof HTTPError ? error.status : undefined;

/** Vrai si le message est peut-être arrivé. */
function isUnsure(error: unknown): boolean {
	const { name, code } = describeError(error);
	return (statusOf(error) ?? 0) >= 500 || name === 'AbortError' || CUT.has(String(code));
}

/** Vrai si réessayer suffit : rien à signaler. */
export function isPassing(error: unknown): boolean {
	const { name, code } = describeError(error);
	return (
		error instanceof TransientError ||
		isUnsure(error) ||
		UNREACHED.has(String(code)) ||
		name.startsWith('RateLimit') ||
		statusOf(error) === 429
	);
}

export interface Slot {
	readonly discordId: string;
	readonly day: Day;
	readonly destination: DestinationKey;
}

interface Hold {
	readonly nextAt: number;
	readonly failures: number;
	/** Le premier essai dont le sort est inconnu. */
	readonly unsureSince?: number;
}

interface AttemptsDeps {
	readonly reminders: TasksRepository['reminders'];
	readonly now: () => Date;
	readonly logger: Logger;
}

const keyOf = ({ discordId, day, destination }: Slot): string =>
	`${discordId}|${day}|${destination}`;

/** Les essais en attente : une minute, puis 2, 4, 8, et 15 au plus. */
function createHolds(now: () => Date) {
	const holds = new Map<string, Hold>();
	const after = (minutes: number): number => now().getTime() + minutes * MINUTE_MS - EARLY_MS;
	return {
		get: (key: string): Hold | undefined => holds.get(key),
		ready: (key: string): boolean => (holds.get(key)?.nextAt ?? 0) <= now().getTime(),
		failed(key: string): void {
			const failures = (holds.get(key)?.failures ?? 0) + 1;
			const minutes = Math.min(2 ** (failures - 1), MAX_DELAY_MINUTES);
			holds.set(key, { failures, nextAt: after(minutes) });
		},
		unsure(key: string): number {
			const held = holds.get(key);
			const failures = held?.unsureSince === undefined ? 1 : held.failures + 1;
			const unsureSince = held?.unsureSince ?? now().getTime();
			holds.set(key, { failures, unsureSince, nextAt: after(1) });
			return failures;
		},
		/** Rien avant ce délai, sans le compter comme un échec. */
		wait: (key: string, minutes: number): void =>
			void holds.set(key, { failures: 0, nextAt: after(minutes) }),
		delete: (key: string): void => void holds.delete(key),
		clear: (): void => {
			holds.clear();
		}
	};
}

interface Memory {
	readonly holds: ReturnType<typeof createHolds>;
	/** Ce qui est parti aujourd'hui, pour ne pas le redemander à la base chaque minute. */
	readonly done: Set<string>;
}

function settle({ holds, done }: Memory, key: string): void {
	done.add(key);
	holds.delete(key);
}

/** Vrai s'il faut envoyer maintenant. */
async function isPending(deps: AttemptsDeps, memory: Memory, slot: Slot): Promise<boolean> {
	const { holds, done } = memory;
	const key = keyOf(slot);
	if (done.has(key)) {
		return false;
	}
	const held = holds.get(key);
	if (held) {
		const since = held.unsureSince;
		if (since !== undefined && deps.now().getTime() - since > NONCE_WINDOW_MS) {
			settle(memory, key);
			return false;
		}
		// Pas parti, ou peut-être : la base, notée avant l'envoi, ne fait plus foi.
		return holds.ready(key);
	}
	if (await deps.reminders.wasSent(slot.discordId, slot.day, slot.destination)) {
		done.add(key);
		return false;
	}
	return true;
}

async function noteFailure(
	{ reminders, logger }: AttemptsDeps,
	memory: Memory,
	{ slot, error }: { slot: Slot; error: unknown }
): Promise<void> {
	const key = keyOf(slot);
	if (isUnsure(error)) {
		if (memory.holds.unsure(key) >= UNSURE_TRIES) {
			settle(memory, key);
			const context = { userId: slot.discordId, err: describeError(error) };
			logger.warn(context, 'tâches : envoi incertain, rappel non réessayé');
		}
		return;
	}
	memory.holds.failed(key);
	// Si la base ne répond pas, la mémoire suffit à réessayer.
	await reminders
		.record(slot.discordId, slot.day, slot.destination, 'failed')
		.catch(() => undefined);
}

/** Note, envoie, et corrige la note en cas d'échec. Relance l'erreur. */
async function noteAndSend(
	deps: AttemptsDeps,
	memory: Memory,
	{ slot, send }: { slot: Slot; send: () => Promise<void> }
): Promise<void> {
	const key = keyOf(slot);
	try {
		await deps.reminders.record(slot.discordId, slot.day, slot.destination, 'sent');
	} catch (error) {
		// Rien n'est parti.
		if (memory.holds.get(key)?.unsureSince === undefined) {
			memory.holds.failed(key);
		}
		throw error;
	}
	try {
		await send();
	} catch (error) {
		await noteFailure(deps, memory, { slot, error });
		throw error;
	}
	settle(memory, key);
}

export function createAttempts(deps: AttemptsDeps) {
	const memory: Memory = { holds: createHolds(deps.now), done: new Set() };

	return {
		pending: (slot: Slot): Promise<boolean> => isPending(deps, memory, slot),
		deliver: (slot: Slot, send: () => Promise<void>): Promise<void> =>
			noteAndSend(deps, memory, { slot, send }),
		holds: memory.holds,
		/** Un nouveau jour : ceux d'avant sont abandonnés. */
		reset(): void {
			memory.done.clear();
			memory.holds.clear();
		}
	};
}

export type Attempts = ReturnType<typeof createAttempts>;
