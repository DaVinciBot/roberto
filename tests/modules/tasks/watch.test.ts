import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Alerter } from '../../../src/core/alerter.js';
import { DataError, TransientError } from '../../../src/core/errors.js';
import { createWatch } from '../../../src/modules/tasks/watch.js';
import { captureLogger } from '../../adapters/support.js';
import { settle } from '../../support/memoryStore.js';
import { createWebhook } from '../../support/webhook.js';

afterEach(() => {
	vi.useRealTimers();
});

const down = () => new TransientError('titre confidentiel', '503');
const refused = () => new DataError('titre confidentiel', '42501');

function setup(alerter?: Alerter) {
	const clock = { now: new Date('2026-12-28T08:00:00Z') };
	const webhook = createWebhook(() => clock.now);
	const journal = captureLogger();
	const deps = {
		alerter: alerter ?? webhook.alerter,
		logger: journal.logger,
		now: () => clock.now
	};
	const watch = createWatch(deps, 'tasks/essai');
	const later = (minutes: number) => {
		clock.now = new Date(clock.now.getTime() + minutes * 60_000);
	};
	const fail = async (error: unknown = down(), context: Record<string, string> = {}) => {
		watch.failed(error, { message: 'tâches : essai en échec', ...context });
		await settle();
	};
	return { ...journal, clock, webhook, watch, later, fail };
}

describe('panne signalée', () => {
	it('journalise et alerte avec la même référence, sans contenu', async () => {
		const h = setup();
		await h.fail(down(), { taskId: 'a' });

		const [entry] = h.entries();
		expect(entry).toMatchObject({
			level: 'warn',
			msg: 'tâches : essai en échec',
			taskId: 'a',
			err: { name: 'TransientError', code: '503' }
		});
		expect(h.webhook.received()).toHaveLength(1);
		expect(h.webhook.received()[0]).toContain(`Référence : \`${String(entry?.reference)}\``);
		expect(`${h.output()}${h.webhook.received().join()}`).not.toContain('confidentiel');
	});

	it('alerte une fois par sorte pendant une panne de 10 heures', async () => {
		const h = setup();
		for (let minute = 0; minute < 600; minute += 1) {
			await h.fail(minute % 2 === 0 ? down() : refused());
			h.later(1);
		}

		expect(h.webhook.kinds()).toEqual([
			'tasks/essai TransientError 503',
			'tasks/essai DataError 42501'
		]);
		// Une répétition qui n'apprend rien n'est pas journalisée.
		expect(h.entries()).toHaveLength(2);
	});

	it('journalise encore chaque échec qui dit pour qui ou pour quoi', async () => {
		const h = setup();
		await h.fail(down(), { userId: '1' });
		await h.fail(down(), { userId: '2' });

		expect(h.entries().map(({ userId }) => userId)).toEqual(['1', '2']);
		expect(h.webhook.received()).toHaveLength(1);
	});

	it('se réarme à la fin de la panne', async () => {
		const h = setup();
		await h.fail();
		h.watch.ended('tâches : essai rétabli');
		h.watch.ended('tâches : essai rétabli');
		h.later(20);
		await h.fail();

		expect(h.webhook.received()).toHaveLength(2);
		expect(h.entries().filter(({ msg }) => msg === 'tâches : essai rétabli')).toHaveLength(1);
	});

	it('se réarme chaque jour à Paris : une alerte perdue repart le lendemain', async () => {
		const h = setup();
		h.webhook.answer(500);
		await h.fail();
		h.webhook.answer(204);
		// Minuit à Paris, pas à Londres.
		h.clock.now = new Date('2026-12-28T22:59:00Z');
		await h.fail();
		expect(h.webhook.received()).toEqual([]);

		h.clock.now = new Date('2026-12-28T23:00:00Z');
		await h.fail();
		await h.fail();

		expect(h.webhook.received()).toHaveLength(1);
	});

	it.each<[string, () => Promise<void>]>([
		['rejette', () => Promise.reject(new Error('titre confidentiel'))],
		[
			'lève',
			() => {
				throw new Error('titre confidentiel');
			}
		],
		['ne finit jamais', () => new Promise(() => undefined)]
	])("n'arrête rien quand l'alerteur %s", async (_, alert) => {
		const h = setup({ alert });

		await expect(h.fail()).resolves.toBeUndefined();

		expect(h.output()).toContain('essai en échec');
		expect(h.output()).not.toContain('confidentiel');
	});
});
