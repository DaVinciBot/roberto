import { describe, expect, it } from 'vitest';
import { newReference } from '../../src/core/reference.js';

describe('newReference', () => {
	it('donne 8 caractères hexadécimaux, différents à chaque fois', () => {
		const references = [newReference(), newReference()];

		for (const reference of references) {
			expect(reference).toMatch(/^[0-9a-f]{8}$/);
		}
		expect(new Set(references).size).toBe(2);
	});
});
