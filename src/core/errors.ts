/** Erreur qui peut garder le code de sa source, seule part journalisable avec son nom. */
class CodedError extends Error {
	declare readonly code?: string;

	constructor(message: string, code?: string) {
		super(message);
		if (code !== undefined) {
			this.code = code;
		}
	}
}

/** Panne passagère (réseau, délai, quota) : réessayer a du sens. */
export class TransientError extends CodedError {
	override readonly name = 'TransientError';
}

/** Donnée incohérente : réessayer ne changera rien, il faut une action humaine. */
export class DataError extends CodedError {
	override readonly name = 'DataError';
}

/** Configuration invalide : le bot s'arrête au démarrage. */
export class ConfigError extends Error {
	override readonly name = 'ConfigError';
}

interface Described {
	name: string;
	code?: string | number;
}

const UNREADABLE = 'UnreadableError';

function read(error: unknown): Described {
	if (!(error instanceof Error)) {
		return { name: 'UnknownError' };
	}
	const name: unknown = error.name;
	if (typeof name !== 'string') {
		return { name: UNREADABLE };
	}
	const code = 'code' in error ? error.code : undefined;
	if (typeof code === 'string' || typeof code === 'number') {
		return { name, code };
	}
	return { name };
}

/**
 * Forme journalisable d'une erreur. Ni le message ni une valeur jetée ne sont
 * recopiés : ils peuvent citer du contenu. Ne lève jamais, même si lire l'erreur
 * lève : elle s'appelle là où plus rien ne rattraperait.
 */
export function describeError(error: unknown): Described {
	try {
		return read(error);
	} catch {
		return { name: UNREADABLE };
	}
}
