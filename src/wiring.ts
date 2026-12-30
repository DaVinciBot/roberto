import { setTimeout as sleep } from 'node:timers/promises';
import { createNotionStore } from './adapters/notion/store.js';
import { createSupabase } from './adapters/supabase/client.js';
import type { Config, TasksConfig } from './core/config.js';
import type { ModuleDefinition, ModuleDeps } from './discord/definitions.js';
import { createHelpModule } from './modules/help/index.js';
import { PRIORITIES, STATUSES } from './modules/tasks/domain/task.js';
import { createTasksModule } from './modules/tasks/index.js';
import { createTasksRepository } from './modules/tasks/repository.js';

/** Rien n'est envoyé à la construction : le module appelle ses services au démarrage. */
function tasksModule(config: Config, tasks: TasksConfig, deps: ModuleDeps): ModuleDefinition {
	const { alerter, logger } = deps;
	return createTasksModule(tasks, {
		...deps,
		bureauRoleId: config.discord.bureauRoleId,
		repository: createTasksRepository(createSupabase(config.supabase)),
		store: createNotionStore(tasks, {
			alerter,
			logger,
			fetch,
			sleep: (ms) => sleep(ms),
			statuses: STATUSES,
			priorities: PRIORITIES
		})
	});
}

/** Modules actifs : commandes, permissions et documentation en sont dérivées. */
export function buildModules(config: Config, deps: ModuleDeps): ModuleDefinition[] {
	const { tasks } = config;
	const modules = tasks ? [tasksModule(config, tasks, deps)] : [];
	const help: ModuleDefinition = createHelpModule(() =>
		[...modules, help].flatMap(({ commands }) => commands)
	);
	return [...modules, help];
}
