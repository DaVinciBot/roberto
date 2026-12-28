/*
 * Avant l'envoi, chaque tâche est relue dans Notion, 20 au plus par personne. Notion en panne :
 * on attend, puis au bout de 2 heures le cache part avec son heure.
 */

import { TransientError } from '../../core/errors.js';
import type { TaskCache } from './cache.js';
import type { Task } from './domain/task.js';
import type { TaskStore } from './store.js';

export const MAX_CHECKED = 20;
const PATIENCE_MS = 2 * 3_600_000;

export interface Checked {
	readonly tasks: readonly Task[];
	/** Au-delà de la limite : comptées, jamais montrées. */
	readonly unchecked: readonly Task[];
	/** L'heure des données, quand elles ne sont pas vérifiées. */
	readonly stale?: Date;
}

interface ChecksDeps {
	readonly store: Pick<TaskStore, 'get'>;
	readonly cache: Pick<TaskCache, 'remove' | 'updatedAt'>;
	readonly now: () => Date;
}

export function createChecks({ store, cache, now }: ChecksDeps) {
	/** Par personne, le début de la panne. */
	const blocked = new Map<string, number>();

	/** Un passage : une tâche partagée n'est relue qu'une fois. */
	function pass() {
		const reads = new Map<string, Promise<Task | undefined>>();
		const read = (id: string): Promise<Task | undefined> => {
			const known = reads.get(id) ?? store.get(id);
			reads.set(id, known);
			return known;
		};

		/** Rien tant qu'il faut attendre Notion. */
		return async (discordId: string, candidates: readonly Task[]): Promise<Checked | undefined> => {
			const checked = candidates.slice(0, MAX_CHECKED);
			const unchecked = candidates.slice(MAX_CHECKED);
			try {
				const tasks: Task[] = [];
				for (const { id } of checked) {
					const task = await read(id);
					if (task) {
						tasks.push(task);
					} else {
						// À la corbeille, elle resterait au cache jusqu'à la relecture complète.
						cache.remove(id);
					}
				}
				blocked.delete(discordId);
				return { tasks, unchecked };
			} catch (error) {
				if (!(error instanceof TransientError)) {
					throw error;
				}
				const since = blocked.get(discordId) ?? now().getTime();
				blocked.set(discordId, since);
				return now().getTime() - since < PATIENCE_MS
					? undefined
					: { tasks: checked, unchecked, stale: cache.updatedAt };
			}
		};
	}

	return {
		pass,
		/** Un nouveau jour : la patience repart de zéro. */
		reset: (): void => {
			blocked.clear();
		}
	};
}

export type Verify = ReturnType<ReturnType<typeof createChecks>['pass']>;
