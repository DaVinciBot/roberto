import type { Config } from './core/config.js';
import type { ModuleDefinition, ModuleDeps } from './discord/definitions.js';

/** Modules actifs : commandes, permissions et documentation en sont dérivées. */
export function buildModules(_config: Config, _deps: ModuleDeps): ModuleDefinition[] {
	return [];
}
