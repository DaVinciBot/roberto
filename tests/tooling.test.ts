import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('outillage', () => {
	it('épingle la même version de Node partout', () => {
		const nvmrc = readFileSync('.nvmrc', 'utf8').trim();
		expect(nvmrc).toMatch(/^24\.\d+\.\d+$/);
		if (existsSync('Dockerfile')) {
			expect(readFileSync('Dockerfile', 'utf8')).toContain(`ARG NODE_VERSION=${nvmrc}`);
		}
	});
});
