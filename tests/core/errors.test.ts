import { describe, expect, it } from 'vitest';
import { DataError, describeError, TransientError } from '../../src/core/errors.js';

describe('code des erreurs de core', () => {
	it.each([TransientError, DataError])('%o garde le code donné', (type) => {
		expect(describeError(new type('détail', '42501'))).toEqual({
			name: type.name,
			code: '42501'
		});
	});

	it.each([TransientError, DataError])("%o n'a pas de propriété sans code", (type) => {
		expect(new type('détail')).not.toHaveProperty('code');
	});
});
