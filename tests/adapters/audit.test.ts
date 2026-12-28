import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAuditLog } from '../../src/adapters/supabase/audit.js';
import { createSupabase } from '../../src/adapters/supabase/client.js';
import type { Alerter } from '../../src/core/alerter.js';
import type { AuditEntry } from '../../src/core/audit.js';
import { describeError } from '../../src/core/errors.js';
import { answering, captureLogger, recordingFetch, SUPABASE, type Answer } from './support.js';

const entry: AuditEntry = {
	actorId: '111111111111111111',
	action: 'tache:supprimer',
	target: '42',
	result: 'success',
	details: { champs: ['echeance', 'responsables'], lot: '7' }
};

function setup(answer?: Answer) {
	const { fetch, requests } = recordingFetch(answer);
	vi.stubGlobal('fetch', fetch);
	const alert = vi.fn<Alerter['alert']>(() => Promise.resolve());
	const { logger, entries, output } = captureLogger();
	const audit = createAuditLog(createSupabase(SUPABASE), { alerter: { alert }, logger });
	return { audit, requests, alert, entries, output };
}

const refused = answering(403, {
	code: '42501',
	message: 'permission denied, Alice',
	details: 'Alice',
	hint: null
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('createAuditLog', () => {
	it('ajoute une ligne, colonne par colonne, sans la redemander', async () => {
		const { audit, requests, alert } = setup();

		await audit.record(entry);

		expect(requests).toHaveLength(1);
		expect(requests[0]?.method).toBe('POST');
		expect(requests[0]?.url.pathname).toBe('/rest/v1/audit_log');
		expect(requests[0]?.url.search).toBe('');
		expect(requests[0]?.headers.get('content-profile')).toBe('roberto');
		expect(requests[0]?.headers.get('prefer') ?? '').not.toContain('return=representation');
		expect(requests[0]?.body).toStrictEqual({
			actor_id: '111111111111111111',
			action: 'tache:supprimer',
			target: '42',
			result: 'success',
			details: { champs: ['echeance', 'responsables'], lot: '7' }
		});
		expect(alert).not.toHaveBeenCalled();
	});

	it('écrit null pour une cible et un détail absents', async () => {
		const { audit, requests } = setup();

		await audit.record({ actorId: '1', action: 'purge', result: 'failure' });

		expect(requests[0]?.body).toStrictEqual({
			actor_id: '1',
			action: 'purge',
			target: null,
			result: 'failure',
			details: null
		});
	});

	it("n'annule pas l'action si l'audit échoue, mais alerte", async () => {
		const { audit, alert } = setup(refused);

		await expect(audit.record(entry)).resolves.toBeUndefined();

		expect(alert).toHaveBeenCalledOnce();
		const [input] = alert.mock.calls[0] ?? [];
		expect(input?.source).toBe('audit');
		expect(input?.reference).toMatch(/^[0-9a-f]{8}$/);
		expect(describeError(input?.error)).toEqual({ name: 'DataError', code: '42501' });
	});

	it("journalise l'action et la référence, ni les détails ni le message", async () => {
		const { audit, alert, entries, output } = setup(refused);

		await audit.record(entry);

		expect(entries()).toContainEqual(
			expect.objectContaining({
				level: 'error',
				action: 'tache:supprimer',
				reference: alert.mock.calls[0]?.[0].reference
			})
		);
		expect(output()).not.toMatch(/Alice|echeance|111111111111111111/);
	});

	it("alerte si un 404 à corps vide ne confirme pas l'écriture", async () => {
		const { audit, alert } = setup(answering(404));

		await audit.record(entry);

		expect(describeError(alert.mock.calls[0]?.[0].error)).toEqual({
			name: 'DataError',
			code: '204'
		});
	});

	it('alerte aussi quand le réseau est coupé', async () => {
		const { audit, alert } = setup(() => Promise.reject(new TypeError('fetch failed')));

		await audit.record(entry);

		expect(describeError(alert.mock.calls[0]?.[0].error)).toEqual({ name: 'TransientError' });
	});

	it('change de référence à chaque échec', async () => {
		const { audit, alert } = setup(refused);

		await audit.record(entry);
		await audit.record(entry);

		expect(alert.mock.calls[0]?.[0].reference).not.toBe(alert.mock.calls[1]?.[0].reference);
	});

	it.each([
		['rejette', () => Promise.reject(new Error('Alice'))],
		[
			'lève',
			(): Promise<void> => {
				throw new Error('Alice');
			}
		]
	])("ne rejette jamais, même si l'alerte %s", async (_, failing) => {
		const { audit, alert, entries, output } = setup(refused);
		alert.mockImplementation(failing);

		await expect(audit.record(entry)).resolves.toBeUndefined();

		expect(entries()).toContainEqual(expect.objectContaining({ level: 'warn' }));
		expect(output()).not.toContain('Alice');
	});
});
