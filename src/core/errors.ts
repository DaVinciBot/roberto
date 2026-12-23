/** Panne passagère (réseau, délai, quota) : réessayer a du sens. */
export class TransientError extends Error {
	override readonly name = 'TransientError';
}

/** Donnée incohérente : réessayer ne changera rien, il faut une action humaine. */
export class DataError extends Error {
	override readonly name = 'DataError';
}

/** Configuration invalide : le bot s'arrête au démarrage. */
export class ConfigError extends Error {
	override readonly name = 'ConfigError';
}

/**
 * Forme journalisable d'une erreur. Ni le message ni une valeur jetée ne sont
 * recopiés : ils peuvent citer du contenu.
 */
export function describeError(error: unknown): { name: string; code?: string | number } {
	if (!(error instanceof Error)) {
		return { name: 'UnknownError' };
	}
	const code = 'code' in error ? error.code : undefined;
	if (typeof code === 'string' || typeof code === 'number') {
		return { name: error.name, code };
	}
	return { name: error.name };
}
