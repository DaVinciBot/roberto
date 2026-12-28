import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ConfigError } from '../src/core/errors.js';
import { loadDevelopmentEnv, logStartupFailure } from '../src/environment.js';
import { captureLogger } from './adapters/support.js';

describe('logStartupFailure', () => {
	it('écrit la liste des variables fautives', () => {
		const { logger, entries } = captureLogger();
		const message = 'Configuration invalide :\n  - DISCORD_GUILD_ID : variable requise';

		logStartupFailure(logger, new ConfigError(message));

		expect(entries()).toContainEqual(expect.objectContaining({ level: 'fatal', msg: message }));
	});

	it("n'écrit pas le message d'une autre erreur", () => {
		const { logger, output } = captureLogger();

		logStartupFailure(logger, new TypeError('secret'));

		expect(output()).toContain('TypeError');
		expect(output()).not.toContain('secret');
	});
});

describe('loadDevelopmentEnv', () => {
	let folder = '';
	let path = '';

	beforeAll(() => {
		folder = mkdtempSync(join(tmpdir(), 'roberto-'));
		path = join(folder, '.env');
		writeFileSync(path, 'A=1\n');
	});

	afterAll(() => {
		rmSync(folder, { recursive: true });
	});

	it.each([{}, { NODE_ENV: 'development' }, { NODE_ENV: '' }])(
		'charge le fichier en développement : %o',
		(env) => {
			const load = vi.fn();

			loadDevelopmentEnv(env, path, load);

			expect(load).toHaveBeenCalledExactlyOnceWith(path);
		}
	);

	it.each(['production', 'test'])('ne charge rien en %s', (NODE_ENV) => {
		const load = vi.fn();

		loadDevelopmentEnv({ NODE_ENV }, path, load);

		expect(load).not.toHaveBeenCalled();
	});

	it("se passe d'un fichier absent", () => {
		const load = vi.fn();

		loadDevelopmentEnv({}, join(folder, 'absent'), load);

		expect(load).not.toHaveBeenCalled();
	});
});
