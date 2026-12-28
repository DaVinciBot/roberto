/*
 * Jamais deux fois : l'envoi est noté en base avant de partir, puis corrigé si Discord le refuse.
 * Un arrêt brutal entre les deux fait perdre ce rappel, mais ne le double pas. Un envoi dont le
 * sort est inconnu le reste : seuls quelques essais de même « nonce », aussitôt, sont permis.
 */

import type { Logger } from '../../core/logger.js';
import type { DestinationKey } from './domain/reminders.js';
import type { Day } from './domain/task.js';
import { isCertain } from './reminderErrors.js';
import type { TasksRepository } from './repository.js';

/** Le ménage s'en sert aussi. */
export { isPassing } from './reminderErrors.js';

const MINUTE_MS = 60_000;
/** Les passages ne tombent pas à la milliseconde près. */
const EARLY_MS = 5_000;
const MAX_DELAY_MINUTES = 15;
/** Discord ne reconnaît un « nonce » que quelques minutes. */
const NONCE_WINDOW_MS = 150_000;
const UNSURE_TRIES = 3;
const ABANDONED = 'tâches : envoi incertain, rappel non réessayé';

export interface Slot {
	readonly discordId: string;
	readonly day: Day;
	readonly destination: DestinationKey;
}

/** `done` : plus rien à faire aujourd'hui ; `wait` : un essai viendra plus tard. */
export type State = 'ready' | 'wait' | 'done';

/** Prépare le message ; rien s'il ne doit plus partir. L'envoi ne fait que poster. */
export type Prepare = () => Promise<(() => Promise<void>) | undefined>;

interface Hold {
	readonly nextAt: number;
	readonly failures: number;
	/** Le premier essai dont le sort est inconnu, et le nombre de ceux-là. */
	readonly unsure?: { readonly since: number; readonly tries: number };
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
		/** Un échec avant l'envoi, ou un refus : un sort inconnu le reste. */
		failed(key: string): void {
			const held = holds.get(key);
			const failures = (held?.failures ?? 0) + 1;
			const unsure = held?.unsure;
			const minutes = unsure ? 1 : Math.min(2 ** (failures - 1), MAX_DELAY_MINUTES);
			holds.set(key, { failures, nextAt: after(minutes), ...(unsure && { unsure }) });
		},
		/** Rend le nombre d'envois au sort inconnu. */
		unsure(key: string): number {
			const held = holds.get(key);
			const since = held?.unsure?.since ?? now().getTime();
			const tries = (held?.unsure?.tries ?? 0) + 1;
			const failures = held?.failures ?? 0;
			holds.set(key, { failures, nextAt: after(1), unsure: { since, tries } });
			return tries;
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
	/** Sûrement pas parti, mais la base dit peut-être encore le contraire. */
	readonly unsent: Map<string, Slot>;
}

function settle({ holds, done }: Memory, key: string): void {
	done.add(key);
	holds.delete(key);
}

function abandon(deps: AttemptsDeps, memory: Memory, slot: Slot): void {
	settle(memory, keyOf(slot));
	deps.logger.warn({ userId: slot.discordId }, ABANDONED);
}

async function stateOf(deps: AttemptsDeps, memory: Memory, slot: Slot): Promise<State> {
	const { holds, done } = memory;
	const key = keyOf(slot);
	if (done.has(key)) {
		return 'done';
	}
	const held = holds.get(key);
	if (held) {
		if (held.unsure && deps.now().getTime() - held.unsure.since > NONCE_WINDOW_MS) {
			abandon(deps, memory, slot);
			return 'done';
		}
		// Pas parti, ou peut-être : la base, notée avant l'envoi, ne fait plus foi.
		return holds.ready(key) ? 'ready' : 'wait';
	}
	if (await deps.reminders.wasSent(slot.discordId, slot.day, slot.destination)) {
		done.add(key);
		return 'done';
	}
	return 'ready';
}

/** Dit à la base que rien n'est parti. Si elle ne répond pas, ce sera retenté à l'arrêt. */
async function noteUnsent({ reminders }: AttemptsDeps, memory: Memory, slot: Slot): Promise<void> {
	const key = keyOf(slot);
	memory.unsent.set(key, slot);
	try {
		await reminders.record(slot.discordId, slot.day, slot.destination, 'failed');
		memory.unsent.delete(key);
	} catch {
		// Gardé dans `unsent`, et la mémoire suffit à réessayer.
	}
}

async function postFailed(
	deps: AttemptsDeps,
	memory: Memory,
	{ slot, error }: { slot: Slot; error: unknown }
): Promise<void> {
	const key = keyOf(slot);
	// Après une réponse perdue, même un refus ne dit rien du premier essai.
	if (isCertain(error) && !memory.holds.get(key)?.unsure) {
		memory.holds.failed(key);
		await noteUnsent(deps, memory, slot);
		return;
	}
	if (memory.holds.unsure(key) >= UNSURE_TRIES) {
		abandon(deps, memory, slot);
	}
}

/** Prépare, note, envoie, et corrige la note si rien n'est parti. Relance l'erreur. */
async function attempt(
	deps: AttemptsDeps,
	memory: Memory,
	{ slot, prepare }: { slot: Slot; prepare: Prepare }
): Promise<void> {
	const key = keyOf(slot);
	let post: (() => Promise<void>) | undefined;
	try {
		post = await prepare();
		if (!post) {
			return;
		}
	} catch (error) {
		memory.holds.failed(key);
		throw error;
	}
	try {
		await deps.reminders.record(slot.discordId, slot.day, slot.destination, 'sent');
	} catch (error) {
		memory.holds.failed(key);
		// La réponse a pu se perdre après l'écriture.
		if (!memory.holds.get(key)?.unsure) {
			await noteUnsent(deps, memory, slot);
		}
		throw error;
	}
	memory.unsent.delete(key);
	try {
		await post();
	} catch (error) {
		await postFailed(deps, memory, { slot, error });
		throw error;
	}
	settle(memory, key);
}

export function createAttempts(deps: AttemptsDeps) {
	const memory: Memory = { holds: createHolds(deps.now), done: new Set(), unsent: new Map() };

	return {
		state: (slot: Slot): Promise<State> => stateOf(deps, memory, slot),
		isDone: (slot: Slot): boolean => memory.done.has(keyOf(slot)),
		deliver: (slot: Slot, prepare: Prepare): Promise<void> =>
			attempt(deps, memory, { slot, prepare }),
		holds: memory.holds,
		/** À l'arrêt : un redémarrage ne doit pas tenir pour envoyé ce qui ne l'est pas. */
		async flush(): Promise<void> {
			await Promise.all([...memory.unsent.values()].map((slot) => noteUnsent(deps, memory, slot)));
		},
		/** Un nouveau jour : ceux d'avant sont abandonnés. */
		reset(): void {
			memory.done.clear();
			memory.unsent.clear();
			memory.holds.clear();
		}
	};
}

export type Attempts = ReturnType<typeof createAttempts>;
