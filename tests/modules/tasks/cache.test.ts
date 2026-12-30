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
		await h.later();
		const second = h.wait(1);
		await h.cache.refresh();
		await h.later();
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
		await h.later();
		expect(ids(h)).toEqual(['a', 'b']);
		await h.cache.load();
		expect(ids(h)).toEqual(['b']);
		expect(h.changes).toEqual([['p']]);
	});

	it('une tâche passée à « Archivée » dans Notion sort du cache', async () => {
		const h = await loaded(task('a', { poleIds: ['p'] }));
		h.store.edit('a', { status: 'Archivée' });
		await h.later();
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
			await h.later();
			h.store.fail('listAll', error);
			await h.cache.load();
			expect(ids(h)).toEqual(['a']);
			expect(h.cache.stale).toBe(true);
			expect(h.cache.updatedAt).toEqual(updatedAt);
			expect(h.cache.loadedAt).toEqual(updatedAt);
			expect(h.warn).toHaveBeenCalledTimes(1);
			await h.later();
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
		await expect(h.cache.refresh()).resolves.toBeUndefined();
		await h.cache.refresh();
		expect(ids(h)).toEqual(['a']);
	});

	it('une erreur inattendue rejette', async () => {
		const h = await loaded();
		h.store.fail('listChangedSince', new TypeError('bogue'));
		await expect(h.later()).rejects.toThrow(TypeError);
		expect(h.cache.stale).toBe(true);
	});
});

describe('alerte des lectures en échec', () => {
	const refused = () => new DataError('titre confidentiel', 'unauthorized');
	const timedOut = () => new TransientError('titre confidentiel', 'timeout');

	async function loaded() {
		const h = createTasksHarness([task('a')]);
		await h.cache.load();
		return h;
	}
	type Harness = Awaited<ReturnType<typeof loaded>>;

	async function failing(h: Harness, error: Error) {
		h.store.fail('listChangedSince', error);
		await h.later();
	}
	const alerted = (h: Harness) => h.alert.mock.calls.map(([input]) => input);

	it('alerte une fois par panne, avec la référence du journal et sans contenu', async () => {
		const h = await loaded();
		await failing(h, timedOut());
		await failing(h, timedOut());

		expect(alerted(h)).toEqual([expect.objectContaining({ source: 'tasks/lecture' })]);
		const [first] = alerted(h);
		const logged = { name: 'TransientError', code: 'timeout' };
		expect(h.warn.mock.calls).toEqual([
			[{ reference: first?.reference, err: logged }, 'tâches : lecture de Notion en échec']
		]);
		expect(JSON.stringify(h.warn.mock.calls)).not.toContain('confidentiel');
	});

	it("alerte de nouveau quand la sorte d'erreur change, une fois par sorte", async () => {
		const h = await loaded();
		for (const error of [timedOut(), refused(), timedOut(), refused()]) {
			await failing(h, error);
		}
		expect(alerted(h).map(({ error }) => (error as DataError).code)).toEqual([
			'timeout',
			'unauthorized'
		]);
	});

	it('journalise la fin de la panne, puis alerte pour la suivante', async () => {
		const h = await loaded();
		await failing(h, refused());
		expect(h.info).not.toHaveBeenCalled();
		await h.later();
		await h.later();
		expect(h.info.mock.calls).toEqual([['tâches : lecture de Notion rétablie']]);
		await failing(h, refused());
		expect(h.alert).toHaveBeenCalledTimes(2);
	});

	it('laisse le premier chargement au démarrage, qui alerte déjà', async () => {
		const h = createTasksHarness();
		h.store.fail('listAll', timedOut());
		await expect(h.cache.load()).rejects.toThrow(TransientError);
		expect(h.alert).not.toHaveBeenCalled();
	});
});

describe('état des lectures annoncé', () => {
	async function watched() {
		const h = await loaded(task('a'));
		const seen: boolean[] = [];
		h.cache.onStaleChange(() => void seen.push(h.cache.stale));
		return { ...h, seen };
	}

	it('prévient à chaque changement', async () => {
		const h = await watched();
		h.store.fail('listChangedSince', down());

		await h.later();
		await h.later();

		expect(h.seen).toEqual([true, false]);
	});

	it("ne prévient pas d'un aller-retour au cours du même passage", async () => {
		const h = await watched();
		h.store.fail('listAll', down());

		await h.cache.pass(async () => {
			await h.cache.load();
			expect(h.cache.stale).toBe(false);
			await h.cache.refresh();
		});

		expect(h.seen).toEqual([]);
		expect(h.cache.stale).toBe(false);
	});

	it('prévient une fois quand le passage finit périmé', async () => {
		const h = await watched();
		h.store.fail('listAll', down());
		h.store.fail('listChangedSince', down());

		await h.cache.pass(async () => {
			await h.cache.load();
			await h.cache.refresh();
		});

		expect(h.seen).toEqual([true]);
	});
});

describe('courses', () => {
	it.each(['listChangedSince', 'listAll'] as const)(
		"%s partie avant une écriture n'écrase pas celle-ci",
		async (method) => {
			const h = await loaded(task('a'));
			h.store.edit('a', { title: 'ancien' });
			const held = h.store.hold(method);
			const read = method === 'listAll' ? h.cache.load() : h.later();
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
			const read = method === 'listAll' ? h.cache.load() : h.later();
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
		const refresh = h.later();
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
		const refresh = h.later();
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
		await h.later();
		await h.cache.load();
		h.cache.put(task('a', { poleIds: ['p'] }));
		expect(h.changes).toEqual([]);
		h.store.edit('a', { poleIds: ['q'] });
		await h.later();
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
		const first = h.later();
		const load = h.cache.load();
		const queued = h.cache.refresh();
		await settle();
		const later = h.wait(5);
		held.release();
		await Promise.all([first, load, queued]);
		expect(h.cache.updatedAt).toEqual(later);
	});

	it("ne fait jamais reculer l'heure des données", async () => {
		const h = await loaded();
		const before = h.cache.updatedAt;
		h.wait(-10);
		await h.cache.refresh();
		expect(h.cache.updatedAt).toEqual(before);
	});

	it('garde le nouvel ordre des pôles sans rien signaler', async () => {
		const h = await loaded(task('a', { poleIds: ['p', 'q'], assigneeIds: ['m', 'n'] }));
		h.store.edit('a', { poleIds: ['q', 'p'], assigneeIds: ['n', 'm'] });
		await h.later();
		expect(h.cache.get('a')?.poleIds).toEqual(['q', 'p']);
		expect(h.changes).toEqual([]);
	});
});
