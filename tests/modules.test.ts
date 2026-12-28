import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataError } from '../src/core/errors.js';
import { createModuleLifecycle } from '../src/modules.js';
import { captureLogger } from './adapters/support.js';
import { module } from './support/app.js';
import { fakeGuild } from './support/discord.js';

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe('démarrage hors délai', () => {
	it('journalise sans contenu un échec tardif, une seule fois signalé', async () => {
		const { logger, entries, output } = captureLogger();
		let fail: (error: Error) => void = () => undefined;
		const late = module('lent', {
			start: () => new Promise<void>((_resolve, reject) => (fail = reject))
		});
		const lifecycle = createModuleLifecycle([late], logger);
		const rejected = vi.fn();
		const started = lifecycle.start(late, fakeGuild()).catch(rejected);
		await vi.advanceTimersByTimeAsync(30_000);
		await started;

		fail(new DataError('titre confidentiel', 'code_tardif'));
		await vi.advanceTimersByTimeAsync(0);

		expect(rejected).toHaveBeenCalledOnce();
		expect(entries()).toEqual([
			expect.objectContaining({
				level: 'warn',
				source: 'module/lent',
				error: { name: 'DataError', code: 'code_tardif' }
			})
		]);
		expect(output()).not.toContain('confidentiel');
		expect(lifecycle.isAvailable('lent')).toBe(false);
	});

	it('ne journalise rien quand le démarrage échoue à temps', async () => {
		const { logger, entries } = captureLogger();
		const failing = module('a', { start: () => Promise.reject(new DataError('non')) });

		await expect(
			createModuleLifecycle([failing], logger).start(failing, fakeGuild())
		).rejects.toThrow(DataError);
		await vi.advanceTimersByTimeAsync(60_000);

		expect(entries()).toEqual([]);
	});
});
