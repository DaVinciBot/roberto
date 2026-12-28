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

	it('ne garde par tâche que ce qui reste à écrire', async () => {
		const h = await loaded(task('a'));
		const { seen, forget } = h.completions;
		forget.mockRejectedValue(down());
		seen.mockRejectedValue(down());
		for (let turn = 0; turn < 5; turn += 1) {
			h.cache.put(task('a', { status: 'Terminée' }));
			await settle();
			h.cache.put(task('a'));
			await settle();
		}
		forget.mockReset().mockResolvedValue(undefined);
		seen.mockReset().mockResolvedValue(undefined);
		await h.cache.refresh(h.wait(1));
		await settle();
		expect(forget).toHaveBeenCalledExactlyOnceWith('a');
		expect(seen).not.toHaveBeenCalled();
	});

	it("n'écrit rien d'une fin annulée avant son envoi", async () => {
		const h = await loaded(task('a'));
		h.cache.put(task('a', { status: 'Terminée' }));
		h.cache.put(task('a'));
		await settle();
		expect(h.completions.seen).not.toHaveBeenCalled();
		expect(h.completions.forget).toHaveBeenCalledExactlyOnceWith('a');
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

describe('réconciliation à chaque chargement complet', () => {
	const EARLY = '2026-12-02';
	const LATE = '2027-01-01';
	const OLD = '2026-12-01';

	it("tâche rouverte pendant l'arrêt puis terminée : la nouvelle date compte", async () => {
		const h = createTasksHarness([task('a', { status: 'En cours' })]);
		await h.completions.seen('a', OLD);
		await h.cache.load();
		await settle();
		h.cache.put(task('a', { status: 'Terminée' }));
		await settle();
		await expect(h.completions.dueBefore(EARLY)).resolves.toEqual([]);
		await expect(h.completions.dueBefore(LATE)).resolves.toEqual(['a']);
	});

	it.each(['disparue', 'Archivée', 'Annulée'] as const)(
		"oublie une tâche %s pendant l'arrêt et garde les terminées",
		async (end) => {
			const h = createTasksHarness([task('b', { status: 'Terminée' })]);
			if (end !== 'disparue') {
				h.store.edit('a', { status: end });
			}
			await h.completions.seen('a', OLD);
			await h.completions.seen('b', OLD);
			await h.cache.load();
			await settle();
			await expect(h.completions.dueBefore(EARLY)).resolves.toEqual(['b']);
		}
	);

	it('réconcilie aussi les chargements suivants, pas la lecture par minute', async () => {
		const h = await loaded();
		await h.completions.seen('a', OLD);
		await h.cache.refresh(h.wait(1));
		await settle();
		await expect(h.completions.dueBefore(LATE)).resolves.toEqual(['a']);
		await h.cache.load();
		await settle();
		await expect(h.completions.dueBefore(LATE)).resolves.toEqual([]);
	});

	it('ne réconcilie pas après un chargement raté', async () => {
		const h = await loaded();
		await h.completions.seen('a', OLD);
		h.store.fail('listAll', down());
		await h.cache.load();
		await settle();
		await expect(h.completions.dueBefore(LATE)).resolves.toEqual(['a']);
	});

	it('garde une fin écrite depuis Discord pendant le chargement', async () => {
		const h = await loaded(task('a'));
		const held = h.store.hold('listAll');
		const load = h.cache.load();
		await settle();
		h.cache.put(task('a', { status: 'Terminée' }));
		await settle();
		held.release();
		await load;
		await settle();
		await expect(h.completions.dueBefore(LATE)).resolves.toEqual(['a']);
		expect(h.completions.forget).not.toHaveBeenCalled();
	});

	it('garde une fin écrite pendant la liste des fins notées', async () => {
		const h = await loaded(task('a'));
		await h.completions.seen('a', OLD);
		const gate = deferred();
		h.completions.dueBefore.mockImplementationOnce(async () => {
			await gate.promise;
			return ['a'];
		});
		await h.cache.load();
		await settle();
		h.cache.put(task('a', { status: 'Terminée' }));
		gate.release();
		await settle();
		await expect(h.completions.dueBefore(LATE)).resolves.toEqual(['a']);
		expect(h.completions.forget).not.toHaveBeenCalled();
	});

	it.each(['dueBefore', 'forget'] as const)(
		'réessaie après un échec de %s, sans faire échouer le chargement',
		async (method) => {
			const h = createTasksHarness();
			await h.completions.seen('a', OLD);
			h.completions[method].mockRejectedValueOnce(down());
			await expect(h.cache.load()).resolves.toBeUndefined();
			await settle();
			expect(h.cache.stale).toBe(false);
			expect(h.warn).toHaveBeenCalledTimes(1);
			await h.cache.refresh(h.wait(1));
			await settle();
			await expect(h.completions.dueBefore(LATE)).resolves.toEqual([]);
		}
	);
});
