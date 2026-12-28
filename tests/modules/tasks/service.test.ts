import { describe, expect, it, vi } from 'vitest';
import { DataError, TransientError } from '../../../src/core/errors.js';
import type { Task } from '../../../src/modules/tasks/domain/task.js';
import { TaskGoneError } from '../../../src/modules/tasks/service.js';
import { deferred, settle, task } from '../../support/memoryStore.js';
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

	it('audite une réussite, avec la page, quand seule la relecture a échoué', async () => {
		const h = await loaded();
		const error = Object.assign(new DataError('illisible', 'created_unreadable'), {
			pageId: 'page-7'
		});
		h.store.fail('create', error);
		const failed = h.service.create('42', { title: 'Secret', assigneeIds: [], poleIds: [] });
		await expect(failed).rejects.toBe(error);
		expect(h.entries).toEqual([
			{
				actorId: '42',
				action: 'task.create',
				target: 'page-7',
				result: 'success',
				details: { fields: ['title'] }
			}
		]);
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

describe('tâche créée mais illisible', () => {
	const unreadable = () =>
		Object.assign(new DataError('tâche créée mais illisible', 'created_unreadable'), {
			pageId: 'page-7',
			cause: new TransientError('titre confidentiel', 'request_timeout')
		});

	async function failedCreation(answer: (h: Awaited<ReturnType<typeof loaded>>) => void) {
		const h = await loaded();
		const error = unreadable();
		h.store.fail('create', error);
		answer(h);
		const creation = h.service.create('42', { title: 'T', assigneeIds: ['m'], poleIds: [] });
		await expect(creation).rejects.toBe(error);
		return h;
	}

	it('relit la page et prévient ses assignés, sans retarder la réponse', async () => {
		let held = { release: (): void => undefined };
		const h = await failedCreation((h) => {
			h.store.edit('page-7', { assigneeIds: ['m'] });
			held = h.store.hold('get');
		});
		expect(h.assigned).not.toHaveBeenCalled();

		held.release();
		await settle();

		expect(h.assigned).toHaveBeenCalledWith(h.cache.get('page-7'), ['m'], '42');
		expect(h.cache.get('page-7')?.assigneeIds).toEqual(['m']);
		expect(h.warn).toHaveBeenCalledWith(
			{ err: { name: 'TransientError', code: 'request_timeout' } },
			'tâches : tâche créée mais illisible'
		);
	});

	it("absorbe l'échec de la seconde lecture", async () => {
		const h = await failedCreation((h) => {
			h.store.fail('get', new TransientError('titre confidentiel'));
		});
		await settle();

		expect(h.assigned).not.toHaveBeenCalled();
		expect(h.store.count('get')).toBe(1);
		expect(h.warn).toHaveBeenCalledWith(
			{
				taskId: 'page-7',
				reference: expect.any(String) as string,
				err: { name: 'TransientError' }
			},
			'tâches : tâche illisible non relue'
		);
		expect(JSON.stringify(h.warn.mock.calls)).not.toContain('confidentiel');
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
		await h.later();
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
		await h.later();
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

describe('actions sur une même tâche', () => {
	const start = task('a', { title: 'Avant', assigneeIds: ['m'] });

	it("une action sans effet ne remet pas l'état d'avant une écriture", async () => {
		const h = await loaded(start);
		const held = h.store.hold('get');
		const noop = h.service.changeStatus('1', 'a', 'Pas commencée');
		const done = h.service.changeStatus('2', 'a', 'Terminée');
		await settle();
		held.release();
		await Promise.all([noop, done]);
		await h.later();
		await settle();
		expect(h.cache.get('a')?.status).toBe('Terminée');
		expect(h.completions.seen).toHaveBeenCalledTimes(1);
		expect(h.completions.forget).not.toHaveBeenCalled();
	});

	it('deux écritures ne sont pas appliquées dans le désordre', async () => {
		const h = await loaded(start);
		const held = h.store.hold('update');
		const title = h.service.update('1', 'a', { title: 'Après' });
		const done = h.service.changeStatus('2', 'a', 'Terminée');
		await settle();
		held.release();
		await Promise.all([title, done]);
		await settle();
		expect(h.cache.get('a')).toMatchObject({ title: 'Après', status: 'Terminée' });
		expect(h.completions.forget).not.toHaveBeenCalled();
	});

	it("un double clic n'assigne, ne prévient et n'audite qu'une fois", async () => {
		const h = await loaded(start);
		const twice = () => h.service.update('1', 'a', { assigneeIds: ['m', 'n'] });
		await Promise.all([twice(), twice()]);
		expect(h.store.count('update')).toBe(1);
		expect(h.assigned).toHaveBeenCalledTimes(1);
		expect(h.entries).toHaveLength(1);
	});

	it('une action sans effet ne remet pas un état plus ancien que la relecture', async () => {
		const h = await loaded(start);
		const held = h.store.hold('get');
		const noop = h.service.changeStatus('1', 'a', 'Pas commencée');
		await settle();
		h.store.edit('a', { title: 'Dans Notion' });
		await h.later();
		held.release();
		await noop;
		expect(h.cache.get('a')?.title).toBe('Dans Notion');
	});

	it("un échec ne bloque pas l'action suivante", async () => {
		const h = await loaded(start);
		h.store.fail('update', down());
		const failed = h.service.update('1', 'a', { title: 'Perdu' });
		const next = h.service.update('2', 'a', { title: 'Après' });
		await expect(failed).rejects.toThrow(TransientError);
		await expect(next).resolves.toMatchObject({ title: 'Après' });
	});

	it('les tâches différentes restent en parallèle', async () => {
		const h = await loaded(start, task('b'));
		const held = h.store.hold('get');
		const first = h.service.changeStatus('1', 'a', 'En cours');
		await h.service.changeStatus('2', 'b', 'En cours');
		expect(h.cache.get('b')?.status).toBe('En cours');
		held.release();
		await first;
	});

	it("l'attente de l'audit ne retient pas l'action suivante", async () => {
		const h = await loaded(start);
		const audit = deferred();
		const record = vi.spyOn(h.audit, 'record').mockImplementationOnce(() => audit.promise);
		const first = h.service.changeStatus('1', 'a', 'En cours');
		await h.service.changeStatus('2', 'a', 'En attente');
		expect(record).toHaveBeenCalledTimes(2);
		audit.release();
		await first;
	});
});

describe('réponse de Notion plus ancienne que la relecture', () => {
	const start = task('a', { title: 'Avant', status: 'En cours', poleIds: ['p'] });

	/** Retient la réponse, puis fait finir une relecture pendant ce temps. */
	async function overtaken(
		h: Awaited<ReturnType<typeof loaded>>,
		method: 'get' | 'update' | 'create',
		act: () => Promise<Task>,
		inNotion: () => void,
		beforeAnswer?: () => void
	) {
		const held = h.store.hold(method);
		const action = act();
		action.catch(() => undefined);
		await settle();
		inNotion();
		await h.later();
		beforeAnswer?.();
		held.release();
		return { action };
	}

	async function trashedThenRestored(
		beforeAnswer?: (h: Awaited<ReturnType<typeof loaded>>) => void
	) {
		const h = await loaded(start);
		h.store.trash('a');
		const { action } = await overtaken(
			h,
			'get',
			() => h.service.changeStatus('1', 'a', 'Terminée'),
			() => h.store.edit('a', { ...start, status: 'Terminée' }),
			() => beforeAnswer?.(h)
		);
		return { h, action };
	}

	it('« disparue » : la tâche rétablie entre-temps est relue et reste', async () => {
		const { h, action } = await trashedThenRestored();
		await expect(action).resolves.toMatchObject({ status: 'Terminée' });
		await settle();
		expect(h.cache.get('a')?.status).toBe('Terminée');
		expect(h.completions.seen).toHaveBeenCalledTimes(1);
		expect(h.completions.forget).not.toHaveBeenCalled();
		expect(h.store.count('get')).toBe(2);
	});

	it("« disparue » puis relecture en panne : l'état relu reste", async () => {
		const { h, action } = await trashedThenRestored((h) => {
			h.store.fail('get', down());
		});
		await expect(action).rejects.toThrow(TransientError);
		await settle();
		expect(h.cache.get('a')?.status).toBe('Terminée');
		expect(h.completions.forget).not.toHaveBeenCalled();
		expect(h.entries).toEqual([]);
	});

	async function lateUpdate(beforeAnswer?: (h: Awaited<ReturnType<typeof loaded>>) => void) {
		const h = await loaded(start);
		const { action } = await overtaken(
			h,
			'update',
			() => h.service.update('1', 'a', { title: 'Après' }),
			() => h.store.edit('a', { status: 'Terminée' }),
			() => beforeAnswer?.(h)
		);
		const result = await action;
		await settle();
		return { h, result };
	}

	it("une réponse tardive d'écriture ne remet pas l'ancien état", async () => {
		const { h, result } = await lateUpdate();
		expect(h.cache.get('a')).toMatchObject({ title: 'Après', status: 'Terminée' });
		expect(result.status).toBe('Terminée');
		expect(h.completions.seen).toHaveBeenCalledTimes(1);
		expect(h.completions.forget).not.toHaveBeenCalled();
		expect(h.store.count('get')).toBe(2);
	});

	it("si la relecture échoue, l'action reste réussie et l'état relu reste", async () => {
		const { h, result } = await lateUpdate((h) => {
			h.store.fail('get', down());
		});
		expect(result.title).toBe('Après');
		expect(h.cache.get('a')?.status).toBe('Terminée');
		expect(h.completions.forget).not.toHaveBeenCalled();
		expect(h.entries.map((entry) => entry.result)).toEqual(['success']);
		expect(h.warn).toHaveBeenCalledTimes(1);
	});

	it('une tâche archivée pendant une écriture ne revient pas', async () => {
		const h = await loaded(start);
		const { action } = await overtaken(
			h,
			'update',
			() => h.service.update('1', 'a', { title: 'Après' }),
			() => h.store.edit('a', { status: 'Archivée' })
		);
		await action;
		expect(h.cache.get('a')).toBeUndefined();
	});

	it('une tâche apparue pendant sa création garde son état le plus récent', async () => {
		const h = await loaded();
		const { action } = await overtaken(
			h,
			'create',
			() => h.service.create('1', { title: 'T', assigneeIds: [], poleIds: [] }),
			() => h.store.edit('new-1', { status: 'Terminée' })
		);
		await action;
		await settle();
		expect(h.cache.get('new-1')?.status).toBe('Terminée');
		expect(h.completions.forget).not.toHaveBeenCalled();
	});
});

describe('modification calculée sur la tâche relue', () => {
	it('reçoit la tâche telle que Notion la donne', async () => {
		const h = createTasksHarness([task('a', { assigneeIds: ['un'] })]);
		await h.cache.load();
		h.store.edit('a', { assigneeIds: ['un', 'deux'] });

		await h.service.update('1', 'a', (current) => ({
			assigneeIds: [...current.assigneeIds, 'trois']
		}));

		expect(h.store.calls.at(-1)?.args[1]).toEqual({ assigneeIds: ['un', 'deux', 'trois'] });
	});

	it("n'écrit rien quand elle ne change rien", async () => {
		const h = createTasksHarness([task('a')]);
		await h.cache.load();

		await h.service.update('1', 'a', () => ({}));

		expect(h.store.count('update')).toBe(0);
		expect(h.entries).toEqual([]);
	});
});

describe('statut sous condition', () => {
	it('range au cache la tâche relue quand la condition refuse', async () => {
		const h = createTasksHarness([task('a')]);
		await h.cache.load();
		h.store.edit('a', { status: 'En cours' });

		await h.service.changeStatus('1', 'a', 'Annulée', () => false);

		expect(h.cache.get('a')?.status).toBe('En cours');
		expect(h.store.count('get')).toBe(1);
	});

	/** La relecture d'avant un refus est retenue, et le cache avance pendant ce temps. */
	async function overtakenRefusal() {
		const h = createTasksHarness([task('a')]);
		await h.cache.load();
		h.store.edit('a', { status: 'En cours' });
		const gate = h.store.hold('get');
		const action = h.service.changeStatus('1', 'a', 'Annulée', () => false);
		await settle();
		h.store.edit('a', { status: 'Terminée' });
		await h.later();
		return { h, gate, action };
	}

	it('ne remet pas un état dépassé au cache après un refus', async () => {
		const { h, gate, action } = await overtakenRefusal();
		gate.release();

		await expect(action).resolves.toMatchObject({ status: 'Terminée' });
		expect(h.cache.get('a')?.status).toBe('Terminée');
	});

	it('rend la tâche relue quand la seconde lecture échoue', async () => {
		const { h, gate, action } = await overtakenRefusal();
		h.store.fail('get', down());
		gate.release();

		await expect(action).resolves.toMatchObject({ status: 'En cours' });
		expect(h.cache.get('a')?.status).toBe('Terminée');
	});

	it('décide sur la tâche relue, et audite comme un changement de statut', async () => {
		const h = createTasksHarness([task('a')]);
		await h.cache.load();
		h.store.edit('a', { status: 'Terminée' });

		await h.service.changeStatus('1', 'a', 'Annulée', ({ status }) => status === 'Pas commencée');
		expect(h.store.count('update')).toBe(0);
		expect(h.entries).toEqual([]);

		await h.service.changeStatus('1', 'a', 'Annulée', ({ status }) => status === 'Terminée');
		expect(h.store.calls.at(-1)?.args[1]).toEqual({ status: 'Annulée' });
		expect(h.entries.at(-1)).toMatchObject({ action: 'task.status' });
	});
});
