import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('outillage', () => {
	it('épingle la même version de Node partout', () => {
		const nvmrc = readFileSync('.nvmrc', 'utf8').trim();
		expect(nvmrc).toMatch(/^26\.\d+\.\d+$/);
		if (existsSync('Dockerfile')) {
			expect(readFileSync('Dockerfile', 'utf8')).toContain(`ARG NODE_VERSION=${nvmrc}`);
		}
	});

	it('garde la même version majeure pour Node et ses types', () => {
		const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
			engines: { node: string };
			devDependencies: { '@types/node': string };
		};
		const major = (version: string) => /\d+/.exec(version)?.[0];
		const runtime = major(readFileSync('.nvmrc', 'utf8'));

		expect(major(pkg.engines.node)).toBe(runtime);
		expect(major(pkg.devDependencies['@types/node'])).toBe(runtime);
	});
});
