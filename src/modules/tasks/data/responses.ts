import { DataError, toStoreError } from '../../../core/errors.js';

/** La part d'une réponse Supabase qui dit si la requête a réussi. */
export interface Answered {
	error: { code?: string } | null;
	status: number;
}

export const READ = [200];
export const UPSERTED = [200, 201];

/**
 * Lève si la réponse n'est pas un succès confirmé. `supabase-js` ne rejette pas,
 * et `postgrest-js` rend par exemple un 404 à corps vide comme un succès (204).
 */
export function confirm({ error, status }: Answered, expected: readonly number[]): void {
	if (error) {
		throw toStoreError(error, status);
	}
	if (!expected.includes(status)) {
		throw new DataError('réponse non confirmée par la base', String(status));
	}
}

/**
 * Les lignes d'une réponse. Une écriture les redemande toujours : c'est ce qui la
 * distingue d'un faux succès.
 */
export function rowsOf<T>(
	response: Answered & { data: T[] | null },
	expected: readonly number[] = READ
): T[] {
	confirm(response, expected);
	if (!Array.isArray(response.data)) {
		throw new DataError('réponse sans lignes', String(response.status));
	}
	return response.data;
}

export const PAGE_SIZE = 1000;
/** Des identifiants dans l'adresse : par lots, pour qu'elle reste courte. */
export const BATCH_SIZE = 100;

/**
 * Toutes les lignes, page après page à partir de la dernière clé lue : la base
 * tronque sans le dire, à une taille qu'on ne suppose pas. Une page vide termine.
 */
export async function allRows<T>(
	page: (after: string | undefined) => PromiseLike<Answered & { data: T[] | null }>,
	keyOf: (row: T) => string
): Promise<T[]> {
	const all: T[] = [];
	let after: string | undefined;
	for (;;) {
		const rows = rowsOf(await page(after));
		const last = rows.at(-1);
		if (last === undefined) {
			return all;
		}
		all.push(...rows);
		after = keyOf(last);
	}
}
