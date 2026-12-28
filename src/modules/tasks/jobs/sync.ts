/* La relecture de Notion : les changements chaque minute, tout une fois par jour. */

import { defineJob, type JobDefinition } from '../../../discord/definitions.js';
import type { TaskCache } from '../cache.js';
import { dayOf, hourOf } from '../domain/dates.js';
import type { Day } from '../domain/task.js';

/** Heure de Paris à partir de laquelle la relecture complète du jour est due. */
const FULL_LOAD_HOUR = 4;

export function createSyncJob({ cache }: { readonly cache: TaskCache }): {
	job: JobDefinition;
	/** Le jour du dernier chargement complet réussi : l'archivage attend celui du jour. */
	lastFullLoadDay: () => Day | undefined;
} {
	const lastFullLoadDay = (): Day | undefined => cache.loadedAt && dayOf(cache.loadedAt);

	/** Après 4 h, tant qu'aucun chargement n'a réussi depuis 4 h ce jour-là. */
	function fullLoadDue(now: Date): boolean {
		const { loadedAt } = cache;
		const doneToday =
			loadedAt !== undefined &&
			dayOf(loadedAt) === dayOf(now) &&
			hourOf(loadedAt) >= FULL_LOAD_HOUR;
		return hourOf(now) >= FULL_LOAD_HOUR && !doneToday;
	}

	/** Un chargement raté n'arrête pas la lecture des changements. */
	async function read(now: Date): Promise<void> {
		if (fullLoadDue(now)) {
			const before = cache.loadedAt;
			await cache.load();
			if (cache.loadedAt !== before) {
				return;
			}
		}
		await cache.refresh();
	}

	/** Un seul passage : le chargement raté suivi d'une lecture réussie ne se voit pas. */
	const run = (now: Date): Promise<void> => cache.pass(() => read(now));

	const job = defineJob({
		name: 'sync',
		description: 'Relit les tâches dans Notion chaque minute, et en entier après 4 h.',
		everyMs: 60_000,
		botPermissions: {},
		intents: {},
		run
	});
	return { job, lastFullLoadDay };
}
