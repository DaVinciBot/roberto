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

/** La longueur que montre une valeur d'alerte : au-delà, elle est coupée. */
const CODE_LIMIT = 200;

/** Autant de noms entiers que l'alerte peut en montrer, puis le nombre des autres. */
function listed(names: readonly string[]): string {
	const full = names.join(', ');
	if (full.length <= CODE_LIMIT) {
		return full;
	}
	for (let kept = names.length - 1; kept > 0; kept -= 1) {
		const others = names.length - kept;
		const rest = `${String(others)} ${others === 1 ? 'autre' : 'autres'}`;
		const text = `${names.slice(0, kept).join(', ')} et ${rest}, voir le journal`;
		if (text.length <= CODE_LIMIT) {
			return text;
		}
	}
	return `${String(names.length)} ${names.length === 1 ? 'nom' : 'noms'}, voir le journal`;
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
				throw new DataError('base Notion non conforme', listed(missing));
			}
			await accounts.load();
			await cache.load();
		}
	};
}
