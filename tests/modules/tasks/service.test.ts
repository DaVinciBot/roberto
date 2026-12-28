import { describe, expect, it, vi } from 'vitest';
import { TransientError } from '../../../src/core/errors.js';
import type { Task } from '../../../src/modules/tasks/domain/task.js';
import { TaskGoneError } from '../../../src/modules/tasks/service.js';
import { settle, task } from '../../support/memoryStore.js';
import { createTasksHarness } from '../../support/tasksHarness.js';

async function loaded(...initial: Task[]) {
	const h = createTasksHarness(initial);
	await h.cache.load();
	h.changes.length = 0;
	const assigned = vi.fn();
	h.service.onAssigned(assigned);
	return { ...h, assigned };
}

const down = () => new TransientError('panne');

describe('créer', () => {
	it('met le cache à jour, audite les noms de champs et prévient les assignés', async () => {
		const h = await loaded();
		const created = await h.service.create('42', {
			title: 'Secret',
			description: 'Détail secret',
			assigneeIds: ['m'],
			poleIds: ['p'],
			priority: 'Haute'
		});
		expect(h.cache.get(created.id)).toEqual(created);
		expect(h.changes).toEqual([['p']]);
		expect(h.assigned).toHaveBeenCalledExactlyOnceWith(created, ['m'], '42');
		expect(h.entries).toEqual([
			{
				actorId: '42',
				action: 'task.create',
				target: created.id,
				result: 'success',
				details: { fields: ['title', 'description', 'assigneeIds', 'poleIds', 'priority'] }
			}
		]);
	});

	it('audite un échec sans cible et laisse remonter', async () => {
		const h = await loaded();
		h.store.fail('create', down());
		const failed = h.service.create('42', { title: 'Secret', assigneeIds: [], poleIds: [] });
		await expect(failed).rejects.toThrow(TransientError);
		expect(h.entries).toEqual([
			{ actorId: '42', action: 'task.create', result: 'failure', details: { fields: ['title'] } }
		]);
		expect(h.store.count('create')).toBe(1);
		expect(h.cache.all()).toEqual([]);
	});

	it('une relecture partie avant ne fait pas disparaître la tâche créée', async () => {
		const h = await loaded();
		const held = h.store.hold('listAll');
		const read = h.cache.load();
		await settle();
		const created = await h.service.create('42', { title: 'T', assigneeIds: [], poleIds: [] });
		held.release();
		await read;
		expect(h.cache.get(created.id)).toEqual(created);
	});
});

describe('modifier', () => {
	const start = task('a', {
		title: 'Avant',
		assigneeIds: ['m'],
		poleIds: ['p'],
		priority: 'Basse',
		due: { start: '2027-01-02' }
	});

	it("n'envoie et n'audite que les champs changés, jamais leur valeur", async () => {
		const h = await loaded(start);
		const updated = await h.service.update('42', 'a', {
			title: 'Après',
			poleIds: ['p'],
			priority: 'Basse'
		});
		expect(h.store.calls.filter(({ method }) => method === 'update')).toEqual([
			{ method: 'update', args: ['a', { title: 'Après' }] }
		]);
		expect(h.cache.get('a')).toEqual(updated);
		expect(h.changes).toEqual([['p']]);
		expect(h.entries).toEqual([
			{
				actorId: '42',
				action: 'task.update',
				target: 'a',
				result: 'success',
				details: { fields: ['title'] }
			}
		]);
		expect(JSON.stringify(h.entries)).not.toContain('Après');
		expect(h.assigned).not.toHaveBeenCalled();
	});

	it('ne fait rien sans changement réel', async () => {
		const h = await loaded(start);
		await h.service.update('42', 'a', {
			title: 'Avant',
			assigneeIds: ['m'],
			poleIds: ['p'],
			priority: 'Basse',
			due: { start: '2027-01-02' },
			status: 'Pas commencée'
		});
		await h.service.changeStatus('42', 'a', 'Pas commencée');
		expect(h.store.count('update')).toBe(0);
		expect(h.entries).toEqual([]);
	});

	it("vide l'échéance et la priorité, puis ne les vide pas deux fois", async () => {
		const h = await loaded(start);
		await h.service.update('42', 'a', { due: null, priority: null });
		await h.service.update('42', 'a', { due: null, priority: null });
		expect(h.store.count('update')).toBe(1);
		expect(h.entries[0]?.details).toEqual({ fields: ['due', 'priority'] });
		expect(h.cache.get('a')).not.toHaveProperty('due');
	});

	it('compare avec la tâche relue, pas avec le cache', async () => {
		const h = await loaded(start);
		h.store.edit('a', { title: 'Dans Notion' });
		await h.service.update('42', 'a', { title: 'Dans Notion' });
		expect(h.store.count('update')).toBe(0);
		expect(h.cache.get('a')?.title).toBe('Dans Notion');
	});

	it('prévient les seuls nouveaux assignés', async () => {
		const h = await loaded(start);
		await h.service.update('42', 'a', { assigneeIds: ['m', 'n'] });
		await h.service.update('42', 'a', { assigneeIds: ['n'] });
		expect(h.assigned).toHaveBeenCalledExactlyOnceWith(expect.anything(), ['n'], '42');
	});

	it('un abonné en échec ne fait pas échouer la modification', async () => {
		const h = await loaded(start);
		h.service.onAssigned(() => {
			throw new Error('titre confidentiel');
		});
		h.service.onAssigned(
			() => Promise.reject(new Error('titre confidentiel')) as unknown as undefined
		);
		await expect(h.service.update('42', 'a', { assigneeIds: ['n'] })).resolves.toBeDefined();
		await settle();
		expect(h.warn).toHaveBeenCalledTimes(2);
		expect(h.entries).toHaveLength(1);
	});

	it('audite un échec avec la cible et garde le cache', async () => {
		const h = await loaded(start);
		h.store.fail('update', down());
		await expect(h.service.update('42', 'a', { title: 'Après' })).rejects.toThrow(TransientError);
		expect(h.entries).toEqual([
			{
				actorId: '42',
				action: 'task.update',
				target: 'a',
				result: 'failure',
				details: { fields: ['title'] }
			}
		]);
		expect(h.cache.get('a')?.title).toBe('Avant');
	});

	it.each(['update', 'changeStatus'] as const)(
		'%s : une tâche disparue donne TaskGoneError et sort du cache',
		async (action) => {
			const h = await loaded(start);
			h.store.trash('a');
			const gone =
				action === 'update'
					? h.service.update('42', 'a', { title: 'Après' })
					: h.service.changeStatus('42', 'a', 'En cours');
			await expect(gone).rejects.toThrow(TaskGoneError);
			expect(h.cache.get('a')).toBeUndefined();
			expect(h.changes).toEqual([['p']]);
			expect(h.store.count('update')).toBe(0);
			expect(h.entries).toEqual([]);
		}
	);
});

describe('changer le statut', () => {
	it('audite le statut et suit le passage par « Terminée »', async () => {
		const h = await loaded(task('a'));
		await h.service.changeStatus('42', 'a', 'Terminée');
		await settle();
		expect(h.completions.seen).toHaveBeenCalledExactlyOnceWith('a', '2026-12-28');
		await h.cache.refresh(h.wait(1));
		await h.service.changeStatus('42', 'a', 'En cours');
		await settle();
		expect(h.completions.forget).toHaveBeenCalledExactlyOnceWith('a');
		expect(h.completions.seen).toHaveBeenCalledTimes(1);
		expect(h.entries[0]).toEqual({
			actorId: '42',
			action: 'task.status',
			target: 'a',
			result: 'success',
			details: { status: 'Terminée' }
		});
	});

	it('« Archivée » sort la tâche du cache et la rend quand même', async () => {
		const h = await loaded(task('a'));
		const archived = await h.service.changeStatus('42', 'a', 'Archivée');
		expect(archived.status).toBe('Archivée');
		expect(h.cache.get('a')).toBeUndefined();
	});
});
