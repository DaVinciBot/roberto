import { DataError, TransientError } from '../../core/errors.js';

/** Réseau coupé ou délai dépassé (0), délai côté serveur (408), quota (429). */
const TRANSIENT_STATUSES = new Set([0, 408, 429]);

/**
 * Traduit une erreur de réponse Supabase, simple objet, en erreur de `core`. Seul
 * le code est repris : `message`, `details` et `hint` peuvent citer des valeurs.
 */
function toCoreError(error: { code?: string }, status: number): TransientError | DataError {
	const code = error.code === '' ? undefined : error.code;
	return TRANSIENT_STATUSES.has(status) || status >= 500
		? new TransientError('Supabase indisponible', code)
		: new DataError('requête refusée par Supabase', code);
}

/**
 * Lève si l'ajout d'une ligne, sans la redemander, n'est pas confirmé par un 201 :
 * `postgrest-js` rend par exemple un 404 à corps vide comme un succès.
 */
export function assertInserted({
	error,
	status
}: {
	error: { code?: string } | null;
	status: number;
}): void {
	if (error) {
		throw toCoreError(error, status);
	}
	if (status !== 201) {
		throw new DataError('écriture non confirmée par Supabase', String(status));
	}
}
