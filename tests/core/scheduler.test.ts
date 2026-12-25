import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigError } from '../../src/core/errors.js';
import { createScheduler } from '../../src/core/scheduler.js';

const NOW = new Date('2026-12-23T12:00:00Z');

type Run = (now: Date) => Promise<void>;

const job = (run: Run = () => Promise.resolve(), name = 'purge', everyMs = 1000) => ({
	name,
	everyMs,
	run: vi.fn<Run>(run)
});

const deps = () => ({ now: () => NOW, onError: vi.fn<(job: string, error: unknown) => void>() });

/** Travail qui ne finit que sur demande. */
function pending() {
	let finish: () => void = () => undefined;
	const promise = new Promise<void>((resolve) => {
		finish = resolve;
	});
	return {
		promise,
		finish: () => {
			finish();
		}
	};
}

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe('createScheduler : exécution', () => {
	it('lance la tâche un intervalle après le démarrage, avec la date de `now`', async () => {
		const purge = job();
		const scheduler = createScheduler([purge], deps());

		await vi.advanceTimersByTimeAsync(5000);
		scheduler.start();
		await vi.advanceTimersByTimeAsync(999);
		expect(purge.run).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);

		expect(purge.run).toHaveBeenCalledExactlyOnceWith(NOW);
		await scheduler.stop();
	});

	it('ne chevauche pas une tâche plus longue que son intervalle', async () => {
		const work = pending();
		const slow = job(() => work.promise);
		const scheduler = createScheduler([slow], deps());
		scheduler.start();

		await vi.advanceTimersByTimeAsync(5000);
		expect(slow.run).toHaveBeenCalledOnce();

		work.finish();
		await vi.advanceTimersByTimeAsync(1000);
		expect(slow.run).toHaveBeenCalledTimes(2);
		await scheduler.stop();
	});

	it("n'attend pas une tâche pour lancer les autres", async () => {
		const work = pending();
		const slow = job(() => work.promise);
		const fast = job(undefined, 'rappels');
		const scheduler = createScheduler([slow, fast], deps());
		scheduler.start();

		await vi.advanceTimersByTimeAsync(3000);

		expect(fast.run).toHaveBeenCalledTimes(3);
		work.finish();
		await scheduler.stop();
	});

	it.each([
		['rejette', () => Promise.reject(new TypeError())],
		[
			'lève',
			(): Promise<void> => {
				throw new TypeError();
			}
		]
	])('continue et appelle `onError` quand une tâche %s', async (_, run) => {
		const failing = job(run);
		const handlers = deps();
		const scheduler = createScheduler([failing], handlers);
		scheduler.start();

		await vi.advanceTimersByTimeAsync(2000);

		expect(failing.run).toHaveBeenCalledTimes(2);
		expect(handlers.onError).toHaveBeenCalledTimes(2);
		expect(handlers.onError).toHaveBeenCalledWith('purge', expect.any(TypeError));
		await scheduler.stop();
	});

	it('survit à un `onError` qui lève', async () => {
		const failing = job(() => Promise.reject(new Error()));
		const handlers = deps();
		handlers.onError.mockImplementation(() => {
			throw new Error();
		});
		const scheduler = createScheduler([failing], handlers);
		scheduler.start();

		await vi.advanceTimersByTimeAsync(2000);

		expect(failing.run).toHaveBeenCalledTimes(2);
		await scheduler.stop();
	});

	it('ne double pas les minuteurs si on démarre deux fois', async () => {
		const purge = job();
		const scheduler = createScheduler([purge], deps());

		scheduler.start();
		scheduler.start();

		expect(vi.getTimerCount()).toBe(1);
		await scheduler.stop();
	});
});

describe('createScheduler : arrêt', () => {
	it('attend les tâches en cours', async () => {
		const work = pending();
		const scheduler = createScheduler([job(() => work.promise)], deps());
		scheduler.start();
		await vi.advanceTimersByTimeAsync(1000);
		const done = vi.fn();

		const stopped = scheduler.stop().then(done);
		await vi.advanceTimersByTimeAsync(5000);
		expect(done).not.toHaveBeenCalled();
		work.finish();
		await stopped;

		expect(done).toHaveBeenCalledOnce();
	});

	it('ne lance plus rien ensuite, même redémarré', async () => {
		const purge = job();
		const scheduler = createScheduler([purge], deps());
		scheduler.start();

		await scheduler.stop();
		scheduler.start();
		await vi.advanceTimersByTimeAsync(5000);

		expect(purge.run).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("s'arrête sans avoir démarré", async () => {
		await expect(createScheduler([job()], deps()).stop()).resolves.toBeUndefined();
	});
});

describe('createScheduler : définitions', () => {
	it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 31])(
		"refuse l'intervalle %s",
		(everyMs) => {
			expect(() => createScheduler([job(undefined, 'purge', everyMs)], deps())).toThrow(
				ConfigError
			);
		}
	);

	it("accepte le plus grand intervalle d'un minuteur", () => {
		expect(() => createScheduler([job(undefined, 'purge', 2 ** 31 - 1)], deps())).not.toThrow();
	});

	it.each(['', '  '])('refuse le nom « %s »', (name) => {
		expect(() => createScheduler([job(undefined, name)], deps())).toThrow(ConfigError);
	});

	it('refuse deux tâches de même nom', () => {
		expect(() => createScheduler([job(), job()], deps())).toThrow(ConfigError);
	});
});
