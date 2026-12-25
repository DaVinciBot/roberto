import { describe, expect, it } from 'vitest';
import { INTENTS, PERMISSIONS } from '../../src/core/permissions.js';

describe('catalogue des permissions', () => {
	it('ne connaît pas Administrator', () => {
		expect(PERMISSIONS).not.toHaveProperty('Administrator');
	});

	it("ne demande que l'intent Guilds", () => {
		expect(Object.keys(INTENTS)).toEqual(['Guilds']);
	});

	it('dit ce que chaque permission et chaque intent permet', () => {
		for (const text of [...Object.values(PERMISSIONS), ...Object.values(INTENTS)]) {
			expect(text.trim()).not.toBe('');
		}
	});
});
