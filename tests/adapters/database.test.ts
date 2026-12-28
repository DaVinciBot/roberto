import { describe, expectTypeOf, it } from 'vitest';
import type { Database } from '../../src/adapters/supabase/database.js';

type Tables = Database['roberto']['Tables'];

/** Vérifié par `pnpm check` : la base refuse ces colonnes à l'ajout. */
describe('types de la base', () => {
	it("ne laisse fournir ni `id` ni `at` à l'ajout", () => {
		expectTypeOf<Tables['alerts']['Insert']['at']>().toEqualTypeOf<undefined>();
		expectTypeOf<Tables['alerts']['Insert']['id']>().toEqualTypeOf<undefined>();
		expectTypeOf<Tables['audit_log']['Insert']['at']>().toEqualTypeOf<undefined>();
		expectTypeOf<Tables['audit_log']['Insert']['id']>().toEqualTypeOf<undefined>();
	});
});
