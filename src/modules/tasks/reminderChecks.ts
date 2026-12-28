/*
 * Avant l'envoi, les tâches sont relues dans Notion. Après un échec passager, plus de lecture de
 * tout le passage ; 2 heures après le plus ancien échec en cours, le cache part avec son heure.
 */

import { TransientError } from '../../core/errors.js';
import type { TaskCache } from './cache.js';
import type { Task } from './domain/task.js';
import type { Account } from './repository.js';
import type { TaskStore } from './store.js';
import type { Watch } from './watch.js';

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
	readonly watch: Pick<Watch, 'failed'>;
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
	/**
	 * Par page en échec, le premier. Une réussite la retire ; un passage qui a lu, et sans
	 * échec, les vide.
	 */
	readonly pages: Map<string, number>;
	/** Les personnes dont une page a échoué à leur dernière lecture, la plus ancienne d'abord. */
	readonly suspects: Set<string>;
	/** Le passage en cours a eu une lecture réussie, ou un échec. */
	read: boolean;
	failed: boolean;
}

/** Une lecture que la panne du passage empêche de tenter. */
const PUT_OFF = Symbol('reportée');

/** Les lectures d'un passage : partagées, et aucune de plus après une panne. */
function createReads({ store, now }: ChecksDeps, outage: Outage) {
	const reads = new Map<string, Promise<Task | undefined>>();
	let down: TransientError | undefined;

	async function fetch(id: string): Promise<Task | undefined> {
		try {
			const task = await store.get(id);
			outage.read = true;
			outage.pages.delete(id);
			return task;
		} catch (error) {
			if (error instanceof TransientError) {
				down = error;
				outage.failed = true;
				outage.pages.set(id, outage.pages.get(id) ?? now().getTime());
			}
			throw error;
		}
	}

	return {
		/** Une page partagée déjà en échec échoue aussi pour qui la demande ensuite. */
		read(id: string): Promise<Task | undefined> | typeof PUT_OFF {
			const known = reads.get(id);
			if (known) {
				return known;
			}
			if (down) {
				return PUT_OFF;
			}
			const next = fetch(id);
			reads.set(id, next);
			return next;
		},
		/** La panne du passage, s'il y en a une. */
		failure: (): TransientError | undefined => down
	};
}

/** Le cache daté après 2 heures ; sinon rien, et un signalement par passage. */
function createFallback(
	{ cache, now, watch }: ChecksDeps,
	outage: Outage,
	failure: () => TransientError | undefined
) {
	let warned = false;
	return (candidates: readonly Task[]): Checked | undefined => {
		const oldest = Math.min(now().getTime(), ...outage.pages.values());
		if (now().getTime() - oldest >= PATIENCE_MS) {
			return { tasks: candidates, stale: cache.updatedAt };
		}
		if (!warned) {
			warned = true;
			const message = 'tâches : rappels reportés, Notion ne répond pas';
			watch.failed(failure(), { message, pages: outage.pages.size });
		}
		return undefined;
	};
}

export function createChecks(deps: ChecksDeps) {
	const { cache } = deps;
	const outage: Outage = { pages: new Map(), suspects: new Set(), read: false, failed: false };
	const shutdown = createShutdown();

	/** Un passage : une tâche partagée n'est relue qu'une fois. */
	function pass() {
		if (outage.read && !outage.failed) {
			outage.pages.clear();
		}
		outage.read = false;
		outage.failed = false;
		const reads = createReads(deps, outage);
		const without = createFallback(deps, outage, reads.failure);

		/** Rien tant qu'il faut attendre Notion, ou dès que l'arrêt commence. */
		return async (discordId: string, candidates: readonly Task[]): Promise<Checked | undefined> => {
			const tasks: Task[] = [];
			try {
				for (const { id } of candidates) {
					const task = await shutdown.unless(async () => reads.read(id));
					if (task === STOPPED) {
						return undefined;
					}
					if (task === PUT_OFF) {
						return without(candidates);
					}
					if (task) {
						tasks.push(task);
					} else {
						// À la corbeille, elle resterait au cache jusqu'à la relecture complète.
						cache.remove(id);
					}
				}
				outage.suspects.delete(discordId);
				return { tasks };
			} catch (error) {
				if (!(error instanceof TransientError)) {
					throw error;
				}
				// Retirée puis remise : elle passe derrière celles qui attendent depuis plus longtemps.
				outage.suspects.delete(discordId);
				outage.suspects.add(discordId);
				return without(candidates);
			}
		};
	}

	return {
		pass,
		stop: shutdown.stop,
		/**
		 * D'abord les personnes sans échec, puis chacune son tour : une page illisible ne retient
		 * ni les unes ni les autres.
		 */
		inOrder(accounts: readonly Account[]): Account[] {
			const turns = [...outage.suspects];
			const turn = ({ discordId }: Account) => turns.indexOf(discordId);
			return [...accounts].sort((one, other) => turn(one) - turn(other));
		},
		/** Un nouveau jour : la patience repart de zéro. */
		reset: (): void => {
			outage.pages.clear();
			outage.suspects.clear();
		}
	};
}

export type Verify = ReturnType<ReturnType<typeof createChecks>['pass']>;
