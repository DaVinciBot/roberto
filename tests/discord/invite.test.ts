import { describe, expect, it } from 'vitest';
import { permissionBits } from '../../src/discord/invite.js';
import { moduleWith } from './fixtures.js';

describe('permissionBits', () => {
	it('demande exactement les permissions déclarées', () => {
		expect(permissionBits([moduleWith('ViewChannel', 'SendMessages')])).toBe(3072n);
	});

	it("ne compte qu'une fois une permission déclarée par plusieurs modules", () => {
		const modules = [moduleWith('ViewChannel'), moduleWith('ViewChannel', 'EmbedLinks')];

		expect(permissionBits(modules)).toBe(1024n + 16384n);
	});

	it('demande 0 sans module', () => {
		expect(permissionBits([])).toBe(0n);
	});
});
