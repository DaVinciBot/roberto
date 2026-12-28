import { describe, expect, it } from 'vitest';
import { assertInserted } from '../../src/adapters/supabase/errors.js';
import { DataError, describeError, TransientError } from '../../src/core/errors.js';

const error = {
	code: '23505',
	message: 'valeur Alice en double',
	details: 'Key (actor_id)=(Alice) already exists.',
	hint: 'Alice'
};

function failureOf(failed: { code?: string }, status: number): Error {
	try {
		assertInserted({ error: failed, status });
	} catch (thrown) {
		return thrown as Error;
	}
	throw new Error("rien n'a été levé");
}

describe('assertInserted', () => {
	it('laisse passer un 201', () => {
		expect(() => {
			assertInserted({ error: null, status: 201 });
		}).not.toThrow();
	});

	it.each([0, 408, 429, 500, 503])('tient le statut %i pour passager', (status) => {
		expect(failureOf(error, status)).toBeInstanceOf(TransientError);
	});

	it.each([200, 400, 401, 403, 404, 409])('tient le statut %i pour définitif', (status) => {
		expect(failureOf(error, status)).toBeInstanceOf(DataError);
	});

	it('garde le code, jamais le message, le détail ni le conseil', () => {
		const converted = failureOf(error, 409);

		expect(describeError(converted)).toEqual({ name: 'DataError', code: '23505' });
		expect(`${converted.message} ${JSON.stringify(converted)}`).not.toContain('Alice');
	});

	it.each([
		[{ code: '' }, 503, 'TransientError'],
		[{}, 401, 'DataError']
	])('sans code de la base, %o garde le statut %i', (withoutCode, status, name) => {
		expect(describeError(failureOf(withoutCode, status))).toEqual({ name, code: String(status) });
	});

	it.each([{ code: '' }, {}])('sans réponse du tout, se passe de code : %o', (withoutCode) => {
		expect(describeError(failureOf(withoutCode, 0))).toEqual({ name: 'TransientError' });
	});
});
