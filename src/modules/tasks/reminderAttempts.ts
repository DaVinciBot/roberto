/*
 * Jamais deux fois : l'envoi est noté en base avant de partir, puis corrigé si Discord le refuse.
 * Un arrêt brutal entre les deux fait perdre ce rappel, mais ne le double pas. Un envoi dont le
 * sort est inconnu le reste : un nouvel essai de même « nonce » n'est permis qu'aussitôt.
 */

import type { Logger } from '../../core/logger.js';
import type { DestinationKey } from './domain/reminders.js';
import type { Day } from './domain/task.js';
import { isCertain } from './reminderErrors.js';
import type { TasksRepository } from './repository.js';
import type { Watch } from './watch.js';

const MINUTE_MS = 60_000;
/** Les passages ne tombent pas à la milliseconde près. */
const EARLY_MS = 5_000;
const MAX_DELAY_MINUTES = 15;
/** Discord ne reconnaît un « nonce » que quelques minutes. */
const NONCE_WINDOW_MS = 150_000;
/** `@discordjs/rest` renvoie 3 fois, à 15 s d'écart : le dernier départ suit le premier de 45 s. */
const RESEND_MS = 45_000;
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
	/** Le départ du premier envoi dont le sort est inconnu. */
	readonly unsureSince?: number;
}

interface AttemptsDeps {
	readonly reminders: TasksRepository['reminders'];
	readonly now: () => Date;
	readonly logger: Logger;
	readonly watch: Pick<Watch, 'failed'>;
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
			const unsureSince = held?.unsureSince;
			const minutes =
				unsureSince === undefined ? Math.min(2 ** (failures - 1), MAX_DELAY_MINUTES) : 1;
			const nextAt = after(minutes);
			holds.set(key, { failures, nextAt, ...(unsureSince !== undefined && { unsureSince }) });
		},
		/** Un envoi parti à `startedAt` a peut-être abouti : l'essai suivant vient sans attendre. */
		unsure(key: string, startedAt: number): void {
			const held = holds.get(key);
			const unsureSince = held?.unsureSince ?? startedAt;
			const nextAt = startedAt + MINUTE_MS - EARLY_MS;
			holds.set(key, { failures: held?.failures ?? 0, nextAt, unsureSince });
		},
		/** Rien avant ce délai, sans le compter comme un échec. */
		wait: (key: string, minutes: number): void =>
			void holds.set(key, { failures: 0, nextAt: after(minutes) }),
		delete: (key: string): void => void holds.delete(key),
		/**
		 * Un échec attend encore son prochain essai, à la fin d'un passage commencé à
		 * `startedAt`. Celui qui était dû et n'a pas été refait n'a plus rien à envoyer.
		 */
		failing: (startedAt: number): boolean =>
			[...holds.values()].some(
				({ failures, unsureSince, nextAt }) =>
					(failures > 0 || unsureSince !== undefined) && nextAt > startedAt
			),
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
	/** Les abandons depuis le démarrage, et ceux déjà annoncés. */
	readonly abandoned: { total: number; told: number };
}

function settle({ holds, done }: Memory, key: string): void {
	done.add(key);
	holds.delete(key);
}

function abandon(deps: AttemptsDeps, memory: Memory, slot: Slot): void {
	settle(memory, keyOf(slot));
	memory.abandoned.total += 1;
	deps.logger.warn({ userId: slot.discordId }, ABANDONED);
}

/** Abandonne un envoi incertain dont un nouvel essai pourrait sortir de la fenêtre. */
function tooLate(deps: AttemptsDeps, memory: Memory, slot: Slot): boolean {
	const since = memory.holds.get(keyOf(slot))?.unsureSince;
	const late = since !== undefined && deps.now().getTime() - since + RESEND_MS > NONCE_WINDOW_MS;
	if (late) {
		abandon(deps, memory, slot);
	}
	return late;
}

async function stateOf(deps: AttemptsDeps, memory: Memory, slot: Slot): Promise<State> {
	const { holds, done } = memory;
	const key = keyOf(slot);
	if (done.has(key)) {
		return 'done';
	}
	if (holds.get(key)) {
		if (tooLate(deps, memory, slot)) {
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
async function noteUnsent(deps: AttemptsDeps, memory: Memory, slot: Slot): Promise<void> {
	const { reminders, watch } = deps;
	const key = keyOf(slot);
	memory.unsent.set(key, slot);
	try {
		await reminders.record(slot.discordId, slot.day, slot.destination, 'failed');
		memory.unsent.delete(key);
	} catch (error) {
		// Gardé dans `unsent`, et la mémoire suffit à réessayer.
		watch.failed(error, { message: 'tâches : envoi manqué non noté', userId: slot.discordId });
	}
}

async function postFailed(
	deps: AttemptsDeps,
	memory: Memory,
	{ slot, error, startedAt }: { slot: Slot; error: unknown; startedAt: number }
): Promise<void> {
	const key = keyOf(slot);
	// Après une réponse perdue, même un refus ne dit rien du premier essai.
	if (isCertain(error) && memory.holds.get(key)?.unsureSince === undefined) {
		memory.holds.failed(key);
		await noteUnsent(deps, memory, slot);
		return;
	}
	memory.holds.unsure(key, startedAt);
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
		// La préparation a pu durer au-delà de la fenêtre.
		if (!post || tooLate(deps, memory, slot)) {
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
		if (memory.holds.get(key)?.unsureSince === undefined) {
			await noteUnsent(deps, memory, slot);
		}
		throw error;
	}
	memory.unsent.delete(key);
	// La note aussi prend du temps ; pour un envoi incertain, la base dit déjà « sent ».
	if (tooLate(deps, memory, slot)) {
		return;
	}
	const startedAt = deps.now().getTime();
	try {
		await post();
	} catch (error) {
		await postFailed(deps, memory, { slot, error, startedAt });
		throw error;
	}
	settle(memory, key);
}

export function createAttempts(deps: AttemptsDeps) {
	const memory: Memory = {
		holds: createHolds(deps.now),
		done: new Set(),
		unsent: new Map(),
		abandoned: { total: 0, told: 0 }
	};

	return {
		state: (slot: Slot): Promise<State> => stateOf(deps, memory, slot),
		isDone: (slot: Slot): boolean => memory.done.has(keyOf(slot)),
		deliver: (slot: Slot, prepare: Prepare): Promise<void> =>
			attempt(deps, memory, { slot, prepare }),
		holds: memory.holds,
		/** Le total des abandons depuis le démarrage, s'il a grandi depuis le dernier appel. */
		newlyAbandoned(): number | undefined {
			const { abandoned } = memory;
			const grown = abandoned.total > abandoned.told;
			abandoned.told = abandoned.total;
			return grown ? abandoned.total : undefined;
		},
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
