import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataError, TransientError } from '../src/core/errors.js';
import type { ModuleDefinition } from '../src/discord/definitions.js';
import { createModuleLifecycle } from '../src/modules.js';
import { captureLogger } from './adapters/support.js';
import { job, module, never } from './support/app.js';
import { fakeGuild } from './support/discord.js';

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

const MINUTE = 60_000;
const down = () => new TransientError('titre confidentiel', '503');

function lifecycleOf(...modules: ModuleDefinition[]) {
	const journal = captureLogger();
	const onFailure = vi.fn<(module: string, error: unknown) => void>();
	const lifecycle = createModuleLifecycle(modules, { logger: journal.logger, onFailure });
	return { ...journal, lifecycle, onFailure };
}

/** Un `start` dont le test décide la fin de chaque appel. */
function held() {
	const calls: { succeed: () => void; fail: (error: Error) => void }[] = [];
	const start = vi.fn(
		() => new Promise<void>((resolve, reject) => calls.push({ succeed: resolve, fail: reject }))
	);
	return { calls, start };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

describe('démarrage hors délai', () => {
	it('signale sans contenu un échec tardif qui demande une action', async () => {
		const { calls, start } = held();
		const late = module('lent', { start });
		const { lifecycle, onFailure, output } = lifecycleOf(late);
		const started = lifecycle.start(late, fakeGuild());
		await vi.advanceTimersByTimeAsync(30_000);
		await started;
		expect(onFailure.mock.calls).toEqual([
			['lent', expect.objectContaining({ name: 'TransientError', code: 'StartTimeout' })]
		]);

		calls[0]?.fail(new DataError('titre confidentiel', 'code_tardif'));
		await vi.advanceTimersByTimeAsync(60 * MINUTE);

		expect(onFailure).toHaveBeenCalledTimes(2);
		expect(onFailure).toHaveBeenLastCalledWith(
			'lent',
			expect.objectContaining({ name: 'DataError', code: 'code_tardif' })
		);
		expect(output()).not.toContain('confidentiel');
		expect(start).toHaveBeenCalledOnce();
		expect(lifecycle.isAvailable('lent')).toBe(false);
	});

	it('ne journalise rien quand le démarrage échoue à temps', async () => {
		const failing = module('a', { start: () => Promise.reject(new DataError('non')) });
		const { lifecycle, onFailure, entries } = lifecycleOf(failing);

		await lifecycle.start(failing, fakeGuild());
		await vi.advanceTimersByTimeAsync(60_000);

		expect(onFailure.mock.calls).toEqual([['a', expect.any(DataError)]]);
		expect(entries()).toEqual([]);
	});

	it("n'essaie pas une seconde fois tant que le premier essai court, et garde sa réussite", async () => {
		const { calls, start } = held();
		const late = module('lent', { start });
		const { lifecycle, onFailure, entries } = lifecycleOf(late);
		const started = lifecycle.start(late, fakeGuild());
		await vi.advanceTimersByTimeAsync(3 * 60 * MINUTE);
		await started;
		expect(start).toHaveBeenCalledOnce();
		expect(lifecycle.isAvailable('lent')).toBe(false);

		calls[0]?.succeed();
		await settle();

		expect(lifecycle.isAvailable('lent')).toBe(true);
		expect(onFailure).toHaveBeenCalledOnce();
		expect(entries()).toEqual([expect.objectContaining({ level: 'info', source: 'module/lent' })]);
	});

	it('reprend après un échec tardif mais passager', async () => {
		const { calls, start } = held();
		const late = module('lent', { start });
		const { lifecycle, onFailure } = lifecycleOf(late);
		void lifecycle.start(late, fakeGuild());
		await vi.advanceTimersByTimeAsync(MINUTE);

		calls[0]?.fail(down());
		await vi.advanceTimersByTimeAsync(MINUTE);
		calls[1]?.succeed();
		await settle();

		expect(lifecycle.isAvailable('lent')).toBe(true);
		expect(onFailure).toHaveBeenCalledOnce();
	});
});

describe('nouveaux essais', () => {
	it("espace les essais de 1 à 15 minutes jusqu'à la réussite, avec un seul signalement", async () => {
		const at: number[] = [];
		const begun = Date.now();
		const start = vi.fn(() => {
			at.push((Date.now() - begun) / MINUTE);
			return at.length < 8 ? Promise.reject(down()) : Promise.resolve();
		});
		const run = vi.fn(() => Promise.resolve());
		const failing = module('a', { start, jobs: [job('purge', { run })] });
		const { lifecycle, onFailure, entries, output } = lifecycleOf(failing);
		const tick = () => lifecycle.jobs[0]?.run(new Date());

		await lifecycle.start(failing, fakeGuild());
		await vi.advanceTimersByTimeAsync(59 * MINUTE);
		await tick();
		expect(run).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(5 * 60 * MINUTE);
		await tick();

		// 1, 2, 4, 8, puis 15 minutes d'attente.
		expect(at).toEqual([0, 1, 3, 7, 15, 30, 45, 60]);
		expect(run).toHaveBeenCalledOnce();
		expect(onFailure).toHaveBeenCalledOnce();
		expect(entries().at(-1)).toMatchObject({ level: 'info', source: 'module/a' });
		expect(output()).not.toContain('confidentiel');
	});

	it.each([
		['DataError', new DataError('schéma', 'Priorité')],
		['TypeError', new TypeError('bogue')]
	])("s'arrête et signale quand un nouvel essai lève une %s", async (name, error) => {
		const start = vi.fn(() => Promise.reject(error));
		start.mockImplementationOnce(() => Promise.reject(down()));
		const failing = module('a', { start });
		const { lifecycle, onFailure } = lifecycleOf(failing);

		await lifecycle.start(failing, fakeGuild());
		await vi.advanceTimersByTimeAsync(3 * 60 * MINUTE);

		expect(start).toHaveBeenCalledTimes(2);
		expect(onFailure).toHaveBeenCalledTimes(2);
		expect(onFailure).toHaveBeenLastCalledWith('a', expect.objectContaining({ name }));
		expect(vi.getTimerCount()).toBe(0);
	});

	it("un arrêt pendant l'attente l'interrompt aussitôt", async () => {
		const start = vi.fn(() => Promise.reject(down()));
		const failing = module('a', { start });
		const { lifecycle } = lifecycleOf(failing);
		await lifecycle.start(failing, fakeGuild());

		await lifecycle.stop();

		expect(vi.getTimerCount()).toBe(0);
		await vi.advanceTimersByTimeAsync(60 * MINUTE);
		expect(start).toHaveBeenCalledOnce();
	});

	it.each(['réussit', 'échoue'])(
		"un arrêt pendant un nouvel essai ne l'attend pas ; s'il %s ensuite, plus rien",
		async (end) => {
			const { calls, start } = held();
			const slow = module('a', { start });
			const { lifecycle, onFailure } = lifecycleOf(slow);
			void lifecycle.start(slow, fakeGuild());
			calls[0]?.fail(down());
			await vi.advanceTimersByTimeAsync(MINUTE);
			expect(calls).toHaveLength(2);

			await lifecycle.stop();
			if (end === 'réussit') {
				calls[1]?.succeed();
			} else {
				calls[1]?.fail(down());
			}
			await vi.advanceTimersByTimeAsync(60 * MINUTE);

			expect(lifecycle.isAvailable('a')).toBe(false);
			expect(start).toHaveBeenCalledTimes(2);
			expect(onFailure).toHaveBeenCalledOnce();
			expect(vi.getTimerCount()).toBe(0);
		}
	);
});

describe('arrêt des modules', () => {
	it("attend tous les arrêts malgré l'échec de l'un, puis le journalise et le remonte", async () => {
		let finish: () => void = () => undefined;
		const slow = module('b', { stop: () => new Promise<void>((resolve) => (finish = resolve)) });
		const failing = module('a', {
			stop: () => Promise.reject(new DataError('titre confidentiel', 'arret_rate'))
		});
		const { lifecycle, entries, output } = lifecycleOf(failing, slow);
		const ended = vi.fn();

		const stopped = lifecycle.stop().catch(ended);
		await settle();
		expect(ended).not.toHaveBeenCalled();
		finish();
		await stopped;

		expect(ended).toHaveBeenCalledExactlyOnceWith(expect.any(DataError));
		expect(entries()).toEqual([
			expect.objectContaining({
				source: 'module/a',
				error: { name: 'DataError', code: 'arret_rate' }
			})
		]);
		expect(output()).not.toContain('confidentiel');
	});

	it('arrête aussi un module dont le démarrage ne finit pas', async () => {
		const stop = vi.fn(() => Promise.resolve());
		const stuck = module('a', { start: never, stop });
		const { lifecycle } = lifecycleOf(stuck);
		void lifecycle.start(stuck, fakeGuild());

		await lifecycle.stop();

		expect(stop).toHaveBeenCalledOnce();
	});
});
