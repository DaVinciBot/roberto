import { describe, expect, it } from 'vitest';
import { DataError, TransientError } from '../../../src/core/errors.js';
import type { Task } from '../../../src/modules/tasks/domain/task.js';
import { settle, task } from '../../support/memoryStore.js';
import { createTasksHarness } from '../../support/tasksHarness.js';

const ids = (h: ReturnType<typeof createTasksHarness>) =>
	h.cache
		.all()
		.map(({ id }) => id)
		.sort();
const down = () => new TransientError('panne');

async function loaded(...initial: Task[]) {
	const h = createTasksHarness(initial);
	await h.cache.load();
	await settle();
	h.changes.length = 0;
	return h;
}

describe('lecture', () => {
	it('charge les tâches, les pôles et les membres, sans les archivées', async () => {
		const h = createTasksHarness([
			task('a'),
			task('b', { status: 'Annulée' }),
			task('c', { status: 'Archivée' })
		]);
		h.store.directory.poles.push({ id: 'p', name: 'Pôle' });
		h.store.directory.members.push({ id: 'm', name: 'Membre' });
		await h.cache.load();
		expect(ids(h)).toEqual(['a', 'b']);
		expect(h.cache.get('a')?.title).toBe('Titre a');
		expect(h.cache.get('c')).toBeUndefined();
		expect(h.cache.poles()).toEqual([{ id: 'p', name: 'Pôle' }]);
		expect(h.cache.members()).toEqual([{ id: 'm', name: 'Membre' }]);
		expect(h.cache.updatedAt).toEqual(h.clock.now);
		expect(h.cache.loadedAt).toEqual(h.clock.now);
		expect(h.cache.stale).toBe(false);
	});

	it('relit depuis la dernière réussite moins deux minutes', async () => {
		const h = await loaded();
		const loadedAt = h.clock.now;
		h.store.fail('listChangedSince', down());
		await h.cache.refresh(h.wait(1));
		const second = h.wait(1);
		await h.cache.refresh(second);
		await h.cache.refresh(h.wait(1));
		const since = h.store.calls
			.filter(({ method }) => method === 'listChangedSince')
			.map(({ args }) => args[0]);
		const before = (date: Date) => new Date(date.getTime() - 120_000);
		expect(since).toEqual([before(loadedAt), before(loadedAt), before(second)]);
		expect(h.cache.updatedAt).toEqual(h.clock.now);
		expect(h.cache.loadedAt).toEqual(loadedAt);
	});

	it('la relecture complète retire une page disparue, pas la lecture par minute', async () => {
		const h = await loaded(task('a', { poleIds: ['p'] }), task('b'));
		h.store.trash('a');
		await h.cache.refresh(h.wait(1));
		expect(ids(h)).toEqual(['a', 'b']);
		await h.cache.load();
		expect(ids(h)).toEqual(['b']);
		expect(h.changes).toEqual([['p']]);
	});

	it('une tâche passée à « Archivée » dans Notion sort du cache', async () => {
		const h = await loaded(task('a', { poleIds: ['p'] }));
		h.store.edit('a', { status: 'Archivée' });
		await h.cache.refresh(h.wait(1));
		expect(ids(h)).toEqual([]);
		expect(h.changes).toEqual([['p']]);
	});
});

describe('panne', () => {
	it.each([down(), new DataError('refus')])(
		"%o garde les données, passe à périmé et ne le journalise qu'une fois",
		async (error) => {
			const h = await loaded(task('a'));
			const updatedAt = h.clock.now;
			h.store.fail('listChangedSince', error);
			await h.cache.refresh(h.wait(1));
			h.store.fail('listAll', error);
			await h.cache.load();
			expect(ids(h)).toEqual(['a']);
			expect(h.cache.stale).toBe(true);
			expect(h.cache.updatedAt).toEqual(updatedAt);
			expect(h.cache.loadedAt).toEqual(updatedAt);
			expect(h.warn).toHaveBeenCalledTimes(1);
			await h.cache.refresh(h.wait(1));
			expect(h.cache.stale).toBe(false);
		}
	);

	it.each(['listPoles', 'listMembers'] as const)(
		"l'échec de %s seul fait échouer toute la relecture",
		async (method) => {
			const h = createTasksHarness([task('a')]);
			h.store.directory.poles.push({ id: 'p', name: 'Pôle' });
			await h.cache.load();
			h.store.directory.poles.push({ id: 'q', name: 'Autre' });
			h.store.edit('b', {});
			h.store.fail(method, down());
			await h.cache.load();
			expect(ids(h)).toEqual(['a']);
			expect(h.cache.poles()).toHaveLength(1);
			expect(h.cache.stale).toBe(true);
		}
	);

	it('le premier chargement rejette, la relecture suivante non', async () => {
		const h = createTasksHarness([task('a')]);
		h.store.fail('listAll', down());
		await expect(h.cache.load()).rejects.toThrow(TransientError);
		expect(h.cache.stale).toBe(true);
		expect(h.cache.loadedAt).toBeUndefined();
		h.store.fail('listAll', down());
		await expect(h.cache.refresh(h.clock.now)).resolves.toBeUndefined();
		await h.cache.refresh(h.clock.now);
		expect(ids(h)).toEqual(['a']);
	});

	it('une erreur inattendue rejette', async () => {
		const h = await loaded();
		h.store.fail('listChangedSince', new TypeError('bogue'));
		await expect(h.cache.refresh(h.wait(1))).rejects.toThrow(TypeError);
		expect(h.cache.stale).toBe(true);
	});
});

describe('courses', () => {
	it.each(['listChangedSince', 'listAll'] as const)(
		"%s partie avant une écriture n'écrase pas celle-ci",
		async (method) => {
			const h = await loaded(task('a'));
			h.store.edit('a', { title: 'ancien' });
			const held = h.store.hold(method);
			const read = method === 'listAll' ? h.cache.load() : h.cache.refresh(h.wait(1));
			await settle();
			h.cache.put(h.store.edit('a', { title: 'récent' }));
			held.release();
			await read;
			expect(h.cache.get('a')?.title).toBe('récent');
		}
	);

	it.each(['listChangedSince', 'listAll'] as const)(
		'%s ne fait pas réapparaître une tâche archivée ou retirée entre-temps',
		async (method) => {
			const h = await loaded(task('a'), task('b'));
			h.store.edit('a', {});
			h.store.edit('b', {});
			const held = h.store.hold(method);
			const read = method === 'listAll' ? h.cache.load() : h.cache.refresh(h.wait(1));
			await settle();
			h.cache.put(h.store.edit('a', { status: 'Archivée' }));
			h.cache.remove('b');
			held.release();
			await read;
			expect(ids(h)).toEqual([]);
		}
	);

	it('un chargement ne perd pas une tâche créée entre-temps', async () => {
		const h = await loaded();
		const held = h.store.hold('listAll');
		const read = h.cache.load();
		await settle();
		h.cache.put(h.store.edit('neuve', {}));
		held.release();
		await read;
		expect(ids(h)).toEqual(['neuve']);
		await h.cache.load();
		h.store.trash('neuve');
		await h.cache.load();
		expect(ids(h)).toEqual([]);
	});

	it('un chargement demandé pendant une relecture passe après elle', async () => {
		const h = await loaded(task('a'));
		const held = h.store.hold('listChangedSince');
		const refresh = h.cache.refresh(h.wait(1));
		const load = h.cache.load();
		await settle();
		expect(h.store.count('listAll')).toBe(1);
		held.release();
		await Promise.all([refresh, load]);
		expect(h.store.count('listAll')).toBe(2);
	});

	it('la relecture suivante attend la fin des trois lectures en échec', async () => {
		const h = await loaded();
		const held = h.store.hold('listMembers');
		h.store.fail('listAll', down());
		const load = h.cache.load();
		const refresh = h.cache.refresh(h.wait(1));
		await settle();
		expect(h.store.count('listChangedSince')).toBe(0);
		held.release();
		await Promise.all([load, refresh]);
		expect(h.store.count('listChangedSince')).toBe(1);
	});

	it("un échec ne bloque pas les lectures d'après", async () => {
		const h = createTasksHarness();
		h.store.fail('listAll', down());
		const first = h.cache.load();
		const second = h.cache.load();
		await expect(first).rejects.toThrow(TransientError);
		await expect(second).resolves.toBeUndefined();
	});
});

describe('changements', () => {
	it("signale l'ancien et le nouveau pôle, et rien quand rien ne change", async () => {
		const h = await loaded(task('a', { poleIds: ['p'] }), task('b', { poleIds: ['r'] }));
		await h.cache.refresh(h.wait(1));
		await h.cache.load();
		h.cache.put(task('a', { poleIds: ['p'] }));
		expect(h.changes).toEqual([]);
		h.store.edit('a', { poleIds: ['q'] });
		await h.cache.refresh(h.wait(1));
		expect(h.changes).toEqual([['p', 'q']]);
	});

	it('un abonné en échec ne gêne ni le cache ni les autres', async () => {
		const h = createTasksHarness([task('a', { poleIds: ['p'] })]);
		const seen: string[] = [];
		h.cache.onChange(() => {
			throw new Error('titre confidentiel');
		});
		h.cache.onChange(() => Promise.reject(new Error('titre confidentiel')) as unknown as undefined);
		h.cache.onChange(() => {
			seen.push('dernier');
		});
		await h.cache.load();
		await settle();
		expect(seen).toEqual(['dernier']);
		expect(ids(h)).toEqual(['a']);
		expect(h.warn).toHaveBeenCalledTimes(2);
		expect(JSON.stringify(h.warn.mock.calls)).not.toContain('confidentiel');
	});
});

describe('heure des données et ordre des identifiants', () => {
	it('date une relecture mise en file de son départ réel', async () => {
		const h = await loaded();
		const held = h.store.hold('listChangedSince');
		const first = h.cache.refresh(h.wait(1));
		const load = h.cache.load();
		const queued = h.cache.refresh(h.clock.now);
		await settle();
		const later = h.wait(5);
		held.release();
		await Promise.all([first, load, queued]);
		expect(h.cache.updatedAt).toEqual(later);
	});

	it("ne fait jamais reculer l'heure des données", async () => {
		const h = await loaded();
		const before = h.cache.updatedAt;
		await h.cache.refresh(h.wait(-10));
		expect(h.cache.updatedAt).toEqual(before);
	});

	it('garde le nouvel ordre des pôles sans rien signaler', async () => {
		const h = await loaded(task('a', { poleIds: ['p', 'q'], assigneeIds: ['m', 'n'] }));
		h.store.edit('a', { poleIds: ['q', 'p'], assigneeIds: ['n', 'm'] });
		await h.cache.refresh(h.wait(1));
		expect(h.cache.get('a')?.poleIds).toEqual(['q', 'p']);
		expect(h.changes).toEqual([]);
	});
});
