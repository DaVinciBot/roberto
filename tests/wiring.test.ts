import { describe, expect, it } from 'vitest';
import { buildModules } from '../src/wiring.js';

describe('buildModules', () => {
	it("n'active encore aucun module", () => {
		expect(buildModules()).toEqual([]);
	});
});
