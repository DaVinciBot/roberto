import { describe, expect, it } from 'vitest';
import { toCoreError } from '../../src/adapters/supabase/errors.js';
import { DataError, describeError, TransientError } from '../../src/core/errors.js';

const error = {
	code: '23505',
	message: 'valeur Alice en double',
	details: 'Key (actor_id)=(Alice) already exists.',
	hint: 'Alice'
};

describe('toCoreError', () => {
	it.each([0, 408, 429, 500, 503])('tient le statut %i pour passager', (status) => {
		expect(toCoreError(error, status)).toBeInstanceOf(TransientError);
	});

	it.each([200, 400, 401, 403, 404, 409])('tient le statut %i pour définitif', (status) => {
		expect(toCoreError(error, status)).toBeInstanceOf(DataError);
	});

	it('garde le code, jamais le message, le détail ni le conseil', () => {
		const converted = toCoreError(error, 409);

		expect(describeError(converted)).toEqual({ name: 'DataError', code: '23505' });
		expect(`${converted.message} ${JSON.stringify(converted)}`).not.toContain('Alice');
	});

	it.each([{ code: '' }, {}])('se passe de code : %o', (withoutCode) => {
		expect(describeError(toCoreError(withoutCode, 0))).toEqual({ name: 'TransientError' });
	});
});
