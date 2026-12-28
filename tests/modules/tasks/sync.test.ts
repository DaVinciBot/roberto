import { describe, expect, it } from 'vitest';
import { TransientError } from '../../../src/core/errors.js';
import { createSyncJob } from '../../../src/modules/tasks/jobs/sync.js';
import { createTasksHarness } from '../../support/tasksHarness.js';

/** Démarre le module à `start` (heure UTC, Paris à +1 en décembre). */
async function started(start: string) {
	const h = createTasksHarness();
	h.clock.now = new Date(start);
	await h.cache.load();
	const sync = createSyncJob({ cache: h.cache });
	/** Un passage à cette heure ; dit ce qui a été lu. */
	async function run(at: string): Promise<string> {
		h.clock.now = new Date(at);
		const loads = h.store.count('listAll');
		await sync.job.run(h.clock.now);
		return h.store.count('listAll') > loads ? 'load' : 'refresh';
	}
	return { ...h, ...sync, run };
}

describe('tâche planifiée sync', () => {
	it('passe chaque minute sans permission ni intent', async () => {
		const { job } = await started('2026-12-28T12:00:00Z');
		expect(job).toMatchObject({ name: 'sync', everyMs: 60_000, botPermissions: {}, intents: {} });
	});

	it('relit tout au premier passage après 4 h à Paris, une fois par jour', async () => {
		const h = await started('2026-12-28T12:00:00Z');
		expect(await h.run('2026-12-28T12:01:00Z')).toBe('refresh');
		expect(await h.run('2026-12-29T02:59:00Z')).toBe('refresh');
		expect(h.lastFullLoadDay()).toBe('2026-12-28');
		expect(await h.run('2026-12-29T03:00:00Z')).toBe('load');
		expect(h.lastFullLoadDay()).toBe('2026-12-29');
		expect(await h.run('2026-12-29T03:01:00Z')).toBe('refresh');
	});

	it('relit après 4 h même si le module a démarré avant, le même jour', async () => {
		const h = await started('2026-12-29T01:00:00Z');
		expect(await h.run('2026-12-29T03:00:00Z')).toBe('load');
	});

	it('réessaie tant que la relecture échoue', async () => {
		const h = await started('2026-12-28T12:00:00Z');
		h.store.fail('listAll', new TransientError('panne'));
		expect(await h.run('2026-12-29T03:00:00Z')).toBe('load');
		expect(h.lastFullLoadDay()).toBe('2026-12-28');
		expect(await h.run('2026-12-29T03:01:00Z')).toBe('load');
		expect(h.lastFullLoadDay()).toBe('2026-12-29');
	});

	it('relit les changements quand le chargement du jour échoue, sans le redire', async () => {
		const h = await started('2026-12-28T12:00:00Z');
		for (const minute of ['00', '01', '02']) {
			h.store.fail('listPoles', new TransientError('panne'));
			h.clock.now = new Date(`2026-12-29T03:${minute}:00Z`);
			h.store.edit(`t${minute}`, {});
			expect(await h.run(`2026-12-29T03:${minute}:00Z`)).toBe('load');
			expect(h.cache.get(`t${minute}`)).toBeDefined();
			expect(h.cache.stale).toBe(false);
		}
		expect(h.store.count('listChangedSince')).toBe(3);
		expect(h.warn).toHaveBeenCalledTimes(1);
		expect(h.lastFullLoadDay()).toBe('2026-12-28');
		expect(await h.run('2026-12-29T03:03:00Z')).toBe('load');
		expect(h.lastFullLoadDay()).toBe('2026-12-29');
		h.store.fail('listChangedSince', new TransientError('panne'));
		await h.run('2026-12-29T03:04:00Z');
		expect(h.cache.stale).toBe(true);
		expect(h.warn).toHaveBeenCalledTimes(2);
	});

	it('reste périmé, avec un seul avertissement, quand tout Notion est en panne', async () => {
		const h = await started('2026-12-28T12:00:00Z');
		for (const minute of ['00', '01']) {
			h.store.fail('listAll', new TransientError('panne'));
			h.store.fail('listChangedSince', new TransientError('panne'));
			await h.run(`2026-12-29T03:${minute}:00Z`);
		}
		expect(h.cache.stale).toBe(true);
		expect(h.warn).toHaveBeenCalledTimes(1);
	});

	it("n'a pas de jour avant le premier chargement", () => {
		const h = createTasksHarness();
		expect(createSyncJob({ cache: h.cache }).lastFullLoadDay()).toBeUndefined();
	});
});
