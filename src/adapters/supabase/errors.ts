import { DataError, toStoreError } from '../../core/errors.js';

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
		throw toStoreError(error, status);
	}
	if (status !== 201) {
		throw new DataError('écriture non confirmée par Supabase', String(status));
	}
}
