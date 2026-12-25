import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAlertStore } from '../../src/adapters/supabase/alertStore.js';
import { createSupabase, type RobertoClient } from '../../src/adapters/supabase/client.js';
import { DataError, describeError, TransientError } from '../../src/core/errors.js';
import { answering, recordingFetch, SUPABASE, type Answer } from './support.js';

const alert = { source: 'purge', errorName: 'TypeError', reference: 'abcd1234' };

function setup(answer?: Answer) {
	const { fetch, requests } = recordingFetch(answer);
	vi.stubGlobal('fetch', fetch);
	return { store: createAlertStore(createSupabase(SUPABASE)), requests };
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('createAlertStore', () => {
	it('ajoute une ligne sans la redemander', async () => {
		const { store, requests } = setup();

		await store.save(alert);

		expect(requests).toHaveLength(1);
		expect(requests[0]).toMatchObject({
			method: 'POST',
			body: { source: 'purge', error_name: 'TypeError', reference: 'abcd1234' }
		});
		expect(requests[0]?.url.pathname).toBe('/rest/v1/alerts');
		expect(requests[0]?.url.search).toBe('');
		expect(requests[0]?.headers.get('content-profile')).toBe('roberto');
		expect(requests[0]?.headers.get('prefer') ?? '').not.toContain('return=representation');
	});

	it('accepte un 201', async () => {
		const { store } = setup(answering(201));

		await expect(store.save(alert)).resolves.toBeUndefined();
	});

	// postgrest-js change un 404 à corps vide en succès de statut 204.
	it.each([
		['un 404 à corps vide', answering(404), '204'],
		['un 200', answering(200), '200']
	])('rejette %s, qui ne confirme aucune écriture', async (_, answer, code) => {
		const { store } = setup(answer);

		const failure: unknown = await store.save(alert).catch((error: unknown) => error);

		expect(describeError(failure)).toEqual({ name: 'DataError', code });
	});

	it.each([
		[403, DataError],
		[503, TransientError]
	])('rejette avec une erreur de core sur un statut %i', async (status, type) => {
		const { store } = setup(answering(status, { code: '42501', message: 'refus' }));

		await expect(store.save(alert)).rejects.toBeInstanceOf(type);
	});

	it('rejette en panne passagère si le réseau est coupé', async () => {
		const { store } = setup(() => Promise.reject(new TypeError('fetch failed')));

		await expect(store.save(alert)).rejects.toBeInstanceOf(TransientError);
	});
});

describe('types provisoires', () => {
	it('refusent de modifier une ligne, les tables étant en ajout seul', () => {
		// Jamais appelée : seule la vérification des types compte.
		const forbidden = (client: RobertoClient) => [
			// @ts-expect-error aucune colonne n'est modifiable
			client.from('alerts').update({ source: 'x' }),
			// @ts-expect-error aucune colonne n'est modifiable
			client.from('audit_log').update({ action: 'x' })
		];

		expect(forbidden).toBeTypeOf('function');
	});
});
