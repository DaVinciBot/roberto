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

/** Réseau coupé ou délai dépassé (0), délai côté serveur (408), quota (429). */
const TRANSIENT_STATUSES = new Set([0, 408, 429]);

/**
 * Traduit l'erreur d'une réponse de la base, simple objet, et son statut HTTP. Seul
 * le code est repris : `message`, `details` et `hint` peuvent citer des valeurs. Sans
 * code de la base, le statut en tient lieu ; 0 veut dire qu'aucune réponse n'est venue.
 */
export function toStoreError(error: { code?: string }, status: number): TransientError | DataError {
	const answered = status === 0 ? undefined : String(status);
	const code = error.code === undefined || error.code === '' ? answered : error.code;
	return TRANSIENT_STATUSES.has(status) || status >= 500
		? new TransientError('base indisponible', code)
		: new DataError('requête refusée par la base', code);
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
