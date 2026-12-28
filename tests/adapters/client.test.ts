import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSupabase } from '../../src/adapters/supabase/client.js';
import { hanging, recordingFetch, SUPABASE, useFakeTimeouts } from './support.js';

const row = { source: 'purge', error_name: 'Error', reference: 'abcd1234' };

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe('createSupabase', () => {
	it("n'envoie aucune requête à la création", async () => {
		const { fetch } = recordingFetch();
		vi.stubGlobal('fetch', fetch);
		useFakeTimeouts();

		createSupabase(SUPABASE);
		await vi.advanceTimersByTimeAsync(120_000);

		expect(fetch).not.toHaveBeenCalled();
	});

	it('ne garde, ne rafraîchit ni ne cherche aucune session', () => {
		const { auth } = createSupabase(SUPABASE);

		for (const option of ['persistSession', 'autoRefreshToken', 'detectSessionInUrl']) {
			expect(Reflect.get(auth, option)).toBe(false);
		}
	});

	it('écrit dans le schéma roberto avec la clé de service', async () => {
		const { fetch, requests } = recordingFetch();
		vi.stubGlobal('fetch', fetch);

		await createSupabase(SUPABASE).from('alerts').insert(row);

		expect(requests).toHaveLength(1);
		expect(requests[0]?.url.href).toBe('https://projet.example.test/rest/v1/alerts');
		expect(requests[0]?.headers.get('content-profile')).toBe('roberto');
		expect(requests[0]?.headers.get('apikey')).toBe(SUPABASE.serviceRoleKey);
	});

	it('abandonne une requête au bout de 5 secondes', async () => {
		vi.stubGlobal('fetch', recordingFetch(hanging).fetch);
		useFakeTimeouts();
		const done = vi.fn();

		void createSupabase(SUPABASE).from('alerts').insert(row).then(done);
		await vi.advanceTimersByTimeAsync(4999);
		expect(done).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);

		expect(done).toHaveBeenCalledWith(expect.objectContaining({ status: 0 }));
	});

	it('abandonne une lecture au bout de 5 secondes, sans la rejouer', async () => {
		const { fetch } = recordingFetch(hanging);
		vi.stubGlobal('fetch', fetch);
		useFakeTimeouts();
		const done = vi.fn();

		void createSupabase(SUPABASE).from('alerts').select('source').then(done);
		await vi.advanceTimersByTimeAsync(5000);

		expect(done).toHaveBeenCalledWith(expect.objectContaining({ status: 0 }));
		expect(fetch).toHaveBeenCalledOnce();
	});

	it("n'obéit pas à un Retry-After : l'échec est rendu aussitôt", async () => {
		const { fetch } = recordingFetch(
			() => new Response(null, { status: 503, headers: { 'retry-after': '3600' } })
		);
		vi.stubGlobal('fetch', fetch);
		useFakeTimeouts();
		const done = vi.fn();

		void createSupabase(SUPABASE).from('alerts').select('source').then(done);
		await vi.advanceTimersByTimeAsync(0);

		expect(done).toHaveBeenCalledWith(expect.objectContaining({ status: 503 }));
		expect(fetch).toHaveBeenCalledOnce();
	});

	it("garde aussi le signal de l'appelant", async () => {
		vi.stubGlobal('fetch', recordingFetch(hanging).fetch);
		useFakeTimeouts();
		const caller = new AbortController();
		const done = vi.fn();

		void createSupabase(SUPABASE).from('alerts').insert(row).abortSignal(caller.signal).then(done);
		await vi.advanceTimersByTimeAsync(10);
		caller.abort();
		await vi.advanceTimersByTimeAsync(0);

		expect(done).toHaveBeenCalledWith(expect.objectContaining({ status: 0 }));
	});
});
