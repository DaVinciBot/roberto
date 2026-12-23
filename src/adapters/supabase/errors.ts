import { DataError, TransientError } from '../../core/errors.js';

/** Réseau coupé ou délai dépassé (0), délai côté serveur (408), quota (429). */
const TRANSIENT_STATUSES = new Set([0, 408, 429]);

/**
 * Traduit une erreur de réponse Supabase, simple objet, en erreur de `core`. Seul
 * le code est repris : `message`, `details` et `hint` peuvent citer des valeurs.
 */
export function toCoreError(error: { code?: string }, status: number): TransientError | DataError {
	const code = error.code === '' ? undefined : error.code;
	return TRANSIENT_STATUSES.has(status) || status >= 500
		? new TransientError('Supabase indisponible', code)
		: new DataError('requête refusée par Supabase', code);
}
