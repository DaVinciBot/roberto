/* Le module des tâches : elles vivent dans Notion. */

import type { TasksConfig } from '../../core/config.js';
import { DataError } from '../../core/errors.js';
import type { ModuleDefinition, ModuleDeps } from '../../discord/definitions.js';
import { createAccounts } from './accounts.js';
import { createTaskCache } from './cache.js';
import { createCompteCommand } from './commands/compte.js';
import { createSyncJob } from './jobs/sync.js';
import fr from './locales/fr.json' with { type: 'json' };
import type { TasksRepository } from './repository.js';
import type { TaskStore } from './store.js';

declare module '../../core/i18n.js' {
	interface LocaleResources {
		tasks: typeof fr;
	}
}

export type TasksDeps = ModuleDeps & {
	readonly repository: TasksRepository;
	readonly store: TaskStore;
	readonly bureauRoleId: string;
};

/** La configuration a déjà servi à construire `repository` et `store`. */
export function createTasksModule(_config: TasksConfig, deps: TasksDeps): ModuleDefinition {
	const { repository, store, audit, now, logger, bureauRoleId } = deps;
	const accounts = createAccounts({ repository: repository.accounts, audit });
	const cache = createTaskCache({ store, completions: repository.completions, now, logger });

	return {
		name: 'tasks',
		locales: { fr },
		commands: [createCompteCommand({ accounts, cache, bureauRoleId })],
		components: [],
		jobs: [createSyncJob({ cache }).job],
		async start() {
			const missing = await store.checkSchema();
			if (missing.length > 0) {
				// L'alerte coupe un code long : le journal garde la liste entière.
				logger.error({ missing }, 'tâches : base Notion non conforme');
				// Des noms de champs, pas des données : l'alerte montre le code.
				throw new DataError('base Notion non conforme', missing.join(', '));
			}
			await accounts.load();
			await cache.load();
		}
	};
}
