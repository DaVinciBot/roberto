import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Config } from '../../core/config.js';
import type { Database } from './database.js';

export type RobertoClient = SupabaseClient<Database, 'roberto'>;

const TIMEOUT_MS = 5_000;

/** Borne chaque requête, sans ignorer le signal qu'elle porte déjà. */
const boundedFetch: typeof fetch = (input, init) => {
	const limit = AbortSignal.timeout(TIMEOUT_MS);
	const signal = init?.signal ? AbortSignal.any([init.signal, limit]) : limit;
	return fetch(input, { ...init, signal });
};

/** Client du schéma `roberto`, sans session : la clé de service suffit. N'envoie rien. */
export function createSupabase(config: Config['supabase']): RobertoClient {
	return createClient<Database, 'roberto'>(config.url, config.serviceRoleKey, {
		// Sans reprise : `postgrest-js` rejouerait les lectures au-delà du délai et obéirait
		// à `Retry-After` sans limite.
		db: { schema: 'roberto', retry: false },
		auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
		global: { fetch: boundedFetch }
	});
}
