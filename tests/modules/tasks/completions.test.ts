import { describe, expect, it } from 'vitest';
import { DataError, TransientError } from '../../../src/core/errors.js';
import type { Task } from '../../../src/modules/tasks/domain/task.js';
import { deferred, settle, task } from '../../support/memoryStore.js';
import { createTasksHarness } from '../../support/tasksHarness.js';

const down = () => new TransientError('panne');

async function loaded(...initial: Task[]) {
	const h = createTasksHarness(initial);
	await h.cache.load();
	await settle();
	h.changes.length = 0;
	return h;
}

describe('tâches terminées', () => {
	const done = task('a', { status: 'Terminée' });

	it('note au premier chargement les tâches déjà terminées, sans redater', async () => {
		const h = createTasksHarness([done]);
		await h.completions.seen('a', '2026-12-01');
		await h.cache.load();
		await settle();
		expect(h.completions.seen).toHaveBeenLastCalledWith('a', '2026-12-28');
		await expect(h.completions.dueBefore('2026-12-02')).resolves.toEqual(['a']);
	});

	it('appelle seen puis forget une seule fois par passage, depuis Notion', async () => {
		const h = await loaded(task('a'));
		h.store.edit('a', { status: 'Terminée' });
		await h.cache.refresh(h.wait(1));
		await h.cache.refresh(h.wait(1));
		await h.cache.load();
		await settle();
		expect(h.completions.seen).toHaveBeenCalledTimes(1);
		h.store.edit('a', { status: 'En cours' });
		await h.cache.refresh(h.wait(1));
		await h.cache.load();
		await settle();
		expect(h.completions.forget).toHaveBeenCalledTimes(1);
		expect(h.completions.seen).toHaveBeenCalledTimes(1);
	});

	it.each(['Archivée', 'disparue'])('oublie une tâche terminée puis %s', async (end) => {
		const h = await loaded(done);
		if (end === 'disparue') {
			h.store.trash('a');
		} else {
			h.store.edit('a', { status: 'Archivée' });
		}
		await h.cache.load();
		await settle();
		expect(h.completions.forget).toHaveBeenCalledExactlyOnceWith('a');
	});

	it("réessaie à la relecture suivante, dans l'ordre", async () => {
		const h = await loaded(task('a'));
		await h.completions.seen('a', '2026-12-01');
		h.completions.forget.mockRejectedValueOnce(down()).mockRejectedValueOnce(down());
		h.cache.put(task('a', { status: 'Terminée' }));
		await settle();
		h.cache.put(task('a', { status: 'En cours' }));
		await settle();
		h.cache.put(task('a', { status: 'Terminée' }));
		await settle();
		expect(h.cache.get('a')?.status).toBe('Terminée');
		expect(h.warn).toHaveBeenCalledTimes(1);
		h.store.fail('listChangedSince', down());
		await h.cache.refresh(h.wait(1));
		await settle();
		// L'oubli d'abord : la date du premier passage ne reste pas.
		await expect(h.completions.dueBefore('2026-12-02')).resolves.toEqual([]);
		await expect(h.completions.dueBefore('2027-01-01')).resolves.toEqual(['a']);
	});

	it('un refus sur une tâche ne bloque pas les autres', async () => {
		const h = createTasksHarness([done, task('b', { status: 'Terminée' })]);
		h.completions.seen.mockRejectedValueOnce(new DataError('refus'));
		await h.cache.load();
		await settle();
		await expect(h.completions.dueBefore('2027-01-01')).resolves.toEqual(['b']);
		await h.cache.refresh(h.wait(1));
		await settle();
		await expect(h.completions.dueBefore('2027-01-01')).resolves.toEqual(['a', 'b']);
	});

	it("garde dans leur ordre les écritures d'une tâche refusée", async () => {
		const h = await loaded(task('a'));
		h.completions.seen.mockRejectedValueOnce(new DataError('refus'));
		h.completions.forget.mockRejectedValue(new DataError('refus'));
		h.cache.put(task('a', { status: 'Terminée' }));
		h.cache.put(task('a'));
		await settle();
		expect(h.completions.forget).toHaveBeenCalledTimes(0);
	});

	it('attend la fin de seen avant forget', async () => {
		const h = await loaded(task('a'));
		const gate = deferred();
		h.completions.seen.mockImplementationOnce(() => gate.promise);
		h.cache.put(task('a', { status: 'Terminée' }));
		await settle();
		h.cache.put(task('a'));
		await settle();
		expect(h.completions.forget).not.toHaveBeenCalled();
		gate.release();
		await settle();
		expect(h.completions.forget).toHaveBeenCalledExactlyOnceWith('a');
	});
});
