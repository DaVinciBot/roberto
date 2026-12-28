/*
 * Avant l'envoi, les tâches sont relues dans Notion. Notion en panne : plus de lecture de tout le
 * passage, on attend, puis 2 heures après le début de la panne le cache part avec son heure.
 */

import { TransientError } from '../../core/errors.js';
import type { TaskCache } from './cache.js';
import type { Task } from './domain/task.js';
import type { TaskStore } from './store.js';

export const MAX_CHECKED = 20;
const PATIENCE_MS = 2 * 3_600_000;

export interface Checked {
	readonly tasks: readonly Task[];
	/** L'heure des données, quand elles ne sont pas vérifiées. */
	readonly stale?: Date;
}

interface ChecksDeps {
	readonly store: Pick<TaskStore, 'get'>;
	readonly cache: Pick<TaskCache, 'remove' | 'updatedAt'>;
	readonly now: () => Date;
}

const STOPPED = Symbol('arrêt');

/** Une lecture peut durer plus que le délai d'arrêt de l'application : on ne l'attend pas. */
function createShutdown() {
	const waiting = new Set<() => void>();
	let stopped = false;
	return {
		async unless<T>(work: () => Promise<T>): Promise<T | typeof STOPPED> {
			if (stopped) {
				return STOPPED;
			}
			let abort = (): void => undefined;
			const aborted = new Promise<typeof STOPPED>((resolve) => {
				abort = () => {
					resolve(STOPPED);
				};
			});
			waiting.add(abort);
			try {
				return await Promise.race([work(), aborted]);
			} finally {
				waiting.delete(abort);
			}
		},
		stop: (): void => {
			stopped = true;
			for (const abort of waiting) {
				abort();
			}
		}
	};
}

interface Outage {
	/** Le début de la panne de Notion, commun à tout le monde. */
	since: number | undefined;
}

/** Les lectures d'un passage : partagées, et aucune de plus après une panne. */
function createReads({ store, now }: ChecksDeps, outage: Outage) {
	const reads = new Map<string, Promise<Task | undefined>>();
	let down: TransientError | undefined;

	async function fetch(id: string): Promise<Task | undefined> {
		try {
			const task = await store.get(id);
			outage.since = undefined;
			return task;
		} catch (error) {
			if (error instanceof TransientError) {
				down = error;
				outage.since ??= now().getTime();
			}
			throw error;
		}
	}

	return (id: string): Promise<Task | undefined> => {
		const known = reads.get(id);
		if (known) {
			return known;
		}
		if (down) {
			return Promise.reject(down);
		}
		const next = fetch(id);
		reads.set(id, next);
		return next;
	};
}

export function createChecks(deps: ChecksDeps) {
	const { cache, now } = deps;
	const outage: Outage = { since: undefined };
	const shutdown = createShutdown();

	/** Un passage : une tâche partagée n'est relue qu'une fois. */
	function pass() {
		const read = createReads(deps, outage);

		/** Rien tant qu'il faut attendre Notion, ou dès que l'arrêt commence. */
		return async (candidates: readonly Task[]): Promise<Checked | undefined> => {
			const tasks: Task[] = [];
			try {
				for (const { id } of candidates) {
					const task = await shutdown.unless(() => read(id));
					if (task === STOPPED) {
						return undefined;
					}
					if (task) {
						tasks.push(task);
					} else {
						// À la corbeille, elle resterait au cache jusqu'à la relecture complète.
						cache.remove(id);
					}
				}
				return { tasks };
			} catch (error) {
				if (!(error instanceof TransientError)) {
					throw error;
				}
				const waited = now().getTime() - (outage.since ?? now().getTime());
				return waited < PATIENCE_MS ? undefined : { tasks: candidates, stale: cache.updatedAt };
			}
		};
	}

	return {
		pass,
		stop: shutdown.stop,
		/** Un nouveau jour : la patience repart de zéro. */
		reset: (): void => {
			outage.since = undefined;
		}
	};
}

export type Verify = ReturnType<ReturnType<typeof createChecks>['pass']>;
