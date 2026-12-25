/* Ce qui précède l'application : le fichier `.env` et l'échec de son assemblage. */

import { existsSync } from 'node:fs';
import { ConfigError, describeError } from './core/errors.js';
import type { Logger } from './core/logger.js';

/** Le message d'une `ConfigError` est le nôtre et ne cite aucune valeur : il s'écrit. */
export function logStartupFailure(logger: Logger, error: unknown): void {
	const message = error instanceof ConfigError ? error.message : 'démarrage impossible';
	logger.fatal({ error: describeError(error) }, message);
}

/** Charge `.env` en développement seulement, s'il existe. */
export function loadDevelopmentEnv(
	env: NodeJS.ProcessEnv,
	path = '.env',
	load = (file: string): void => {
		process.loadEnvFile(file);
	}
): void {
	const mode = env.NODE_ENV ?? '';
	if ((mode === '' || mode === 'development') && existsSync(path)) {
		load(path);
	}
}
