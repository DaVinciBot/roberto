import { describe, expect, it } from 'vitest';
import { DataError } from '../../../src/core/errors.js';
import { createFakeNotion, fakeId, POLES_SOURCE, TASKS_SOURCE } from '../../support/fakeNotion.js';
import { setup } from './support.js';

const FIELDS = [
	'Nom',
	'Status',
	'Assignés',
	'Deadline',
	'Priorité',
	'Project',
	'Parent-task',
	'Sub-tasks',
	'Blocked by'
];

const many = (count: number, from = 1): string[] =>
	Array.from({ length: count }, (_, index) => fakeId(from + index));

describe('lecture des tâches', () => {
	it('lit chaque champ', async () => {
		const { notion, store } = setup();
		const page = notion.addTask({
			Nom: 'Préparer la salle',
			Status: 'Bloquée',
			Assignés: many(2),
			Deadline: { start: '2026-12-28T14:00:00.000+01:00', end: '2026-12-30' },
			Priorité: 'Urgente',
			Project: many(1, 10),
			'Parent-task': many(1, 20),
			'Sub-tasks': many(2, 30),
			'Blocked by': many(1, 40)
		});

		await expect(store.listAll()).resolves.toEqual([
			{
				id: page.id,
				url: `https://notion.example.test/${page.id.replaceAll('-', '')}`,
				title: 'Préparer la salle',
				status: 'Bloquée',
				assigneeIds: many(2),
				due: { start: '2026-12-28T14:00:00.000+01:00', end: '2026-12-30' },
				priority: 'Urgente',
				poleIds: many(1, 10),
				parentId: fakeId(20),
				subtaskIds: many(2, 30),
				blockedByIds: many(1, 40)
			}
		]);
	});

	it('laisse absents les champs vides', async () => {
		const { notion, store } = setup();
		const page = notion.addTask({ Nom: '' });

		const [task] = await store.listAll();

		expect(task).toStrictEqual({
			id: page.id,
			url: expect.any(String),
			title: '',
			status: 'En cours',
			assigneeIds: [],
			poleIds: [],
			subtaskIds: [],
			blockedByIds: []
		});
	});

	it('demande les neuf champs', async () => {
		const { notion, store } = setup();

		await store.listAll();

		expect(notion.requests[0]?.query.getAll('filter_properties')).toEqual(FIELDS);
	});

	it('écarte les tâches archivées, sauf dans les changements récents', async () => {
		const { notion, store } = setup();
		notion.addTask({ Status: 'Archivée' });
		notion.addTask({ Status: 'Terminée' });

		await expect(store.listAll()).resolves.toHaveLength(1);
		await expect(store.listChangedSince(new Date(0))).resolves.toHaveLength(2);
	});

	it('ne rend que les changements depuis la date', async () => {
		const { notion, store } = setup();
		notion.addTask({}, { lastEdited: '2026-12-28T10:00:00.000Z' });
		const recent = notion.addTask({}, { lastEdited: '2026-12-28T11:00:00.000Z' });

		const tasks = await store.listChangedSince(new Date('2026-12-28T10:30:00Z'));

		expect(tasks.map((task) => task.id)).toEqual([recent.id]);
	});

	it('lit toutes les pages de résultats', async () => {
		const { notion, store } = setup();
		for (let index = 0; index < 250; index += 1) {
			notion.addTask();
		}

		await expect(store.listAll()).resolves.toHaveLength(250);
		expect(notion.requests).toHaveLength(3);
	});

	it('échoue plutôt que de tronquer un résultat plafonné', async () => {
		const { notion, store } = setup();
		notion.state.queryLimit = 2;
		many(3).forEach(() => notion.addTask());

		await expect(store.listAll()).rejects.toMatchObject({
			name: 'DataError',
			code: 'query_result_limit_reached'
		});
	});

	it('lit en entier les relations et les personnes tronquées', async () => {
		const { notion, store } = setup();
		notion.addTask({ Assignés: many(130), 'Sub-tasks': many(27, 200) });

		const [task] = await store.listAll();

		expect(task?.assigneeIds).toEqual(many(130));
		expect(task?.subtaskIds).toEqual(many(27, 200));
	});
});

describe('pages illisibles', () => {
	it.each([
		['Status', 'unknown_status'],
		['Priorité', 'unknown_priority']
	])('écarte la page au %s inconnu, avec une alerte sans titre', async (field, code) => {
		const { notion, store, alert, output } = setup();
		notion.state.schema[field]?.options?.push('Inventé');
		const bad = notion.addTask({ Nom: 'Titre secret', [field]: 'Inventé' });
		notion.addTask({ Nom: 'Lisible' });

		const tasks = await store.listAll();

		expect(tasks.map((task) => task.title)).toEqual(['Lisible']);
		expect(alert).toHaveBeenCalledExactlyOnceWith({
			source: 'notion',
			error: expect.objectContaining({ name: 'DataError', code }),
			reference: bad.id
		});
		expect(output()).toContain(bad.id);
		expect(output()).not.toContain('Titre secret');
	});

	it("écarte une page dont un champ n'a pas le bon type", async () => {
		const { notion, store, alert } = setup();
		notion.addTask();
		notion.state.schema.Priorité = { id: 'prio', type: 'multi_select' };

		await expect(store.listAll()).resolves.toEqual([]);
		expect(alert).toHaveBeenCalledOnce();
	});
});

/** Un faux Notion dont la lecture d'un champ tronqué échoue pour une page. */
function refusingProperties(status: number, code: string) {
	const notion = createFakeNotion();
	const bad = notion.addTask({ Nom: 'Titre secret', 'Sub-tasks': many(30, 100) });
	notion.addTask({ Nom: 'Lisible', 'Sub-tasks': many(30, 200) });
	const fetch: typeof globalThis.fetch = (input, init) => {
		const url = input instanceof Request ? input.url : input.toString();
		if (url.includes(`pages/${bad.id}/properties/`)) {
			notion.fail({ status, code });
		}
		return notion.fetch(input, init);
	};
	return { ...setup(fetch), bad };
}

describe('champ tronqué illisible', () => {
	it('écarte la page de la liste avec une alerte, les autres sont lues', async () => {
		const { store, alert, bad, output } = refusingProperties(404, 'object_not_found');

		const tasks = await store.listAll();

		expect(tasks.map((task) => task.title)).toEqual(['Lisible']);
		expect(alert).toHaveBeenCalledExactlyOnceWith({
			source: 'notion',
			error: expect.objectContaining({ name: 'DataError', code: 'object_not_found' }),
			reference: bad.id
		});
		expect(output()).not.toContain('Titre secret');
	});

	it.each([
		[401, 'unauthorized', 'DataError'],
		[403, 'restricted_resource', 'DataError'],
		[503, 'service_unavailable', 'TransientError']
	])('fait échouer la liste sur un %i', async (status, code, name) => {
		const { store, alert } = refusingProperties(status, code);

		await expect(store.listAll()).rejects.toMatchObject({ name, code });
		expect(alert).not.toHaveBeenCalled();
	});

	it('ne fait pas passer la tâche pour absente dans get', async () => {
		const { store, bad } = refusingProperties(404, 'object_not_found');

		await expect(store.get(bad.id)).rejects.toBeInstanceOf(DataError);
	});
});

describe('échéance avec fuseau', () => {
	const due = (start: string, time_zone: string) => ({ Deadline: { start, time_zone } });

	it.each([
		['une heure de Paris', '2026-12-28T14:00:00.000', 'Europe/Paris'],
		['un jour seul', '2026-12-28', 'America/New_York'],
		['une heure avec décalage', '2026-12-28T14:00:00.000-05:00', 'America/New_York']
	])('lit %s', async (_, start, zone) => {
		const { notion, store } = setup();
		notion.addTask(due(start, zone));

		await expect(store.listAll()).resolves.toMatchObject([{ due: { start } }]);
	});

	it("écarte une heure sans décalage d'un autre fuseau, avec une alerte", async () => {
		const { notion, store, alert } = setup();
		notion.addTask(due('2026-12-28T14:00:00.000', 'America/New_York'));

		await expect(store.listAll()).resolves.toEqual([]);
		expect(alert).toHaveBeenCalledWith(
			expect.objectContaining({
				error: expect.objectContaining({ code: 'unsupported_time_zone' })
			})
		);
	});
});

describe('get', () => {
	it('rend la tâche, identifiant avec ou sans tirets', async () => {
		const { notion, store } = setup();
		const page = notion.addTask({ Nom: 'Une' });

		await expect(store.get(page.id)).resolves.toMatchObject({ id: page.id, title: 'Une' });
	});

	it('reconnaît la base donnée sans tirets', async () => {
		const { notion, store } = setup(undefined, TASKS_SOURCE.replaceAll('-', ''));
		const page = notion.addTask();

		await expect(store.get(page.id)).resolves.toMatchObject({ id: page.id });
	});

	it.each([
		['à la corbeille', { inTrash: true }],
		['archivée par Notion', { isArchived: true }],
		["d'une autre base", { sourceId: POLES_SOURCE }]
	])('ne rend pas une page %s', async (_, changes) => {
		const { notion, store } = setup();
		const page = notion.addTask({}, changes);

		await expect(store.get(page.id)).resolves.toBeUndefined();
	});

	it('ne rend rien pour une page introuvable, sans réessayer', async () => {
		const { notion, store } = setup();

		await expect(store.get(fakeId(999))).resolves.toBeUndefined();
		expect(notion.requests).toHaveLength(1);
	});

	it('ne rend rien pour une page illisible', async () => {
		const { notion, store, alert } = setup();
		const page = notion.addTask({ Status: 'Inventé' });

		await expect(store.get(page.id)).resolves.toBeUndefined();
		expect(alert).toHaveBeenCalledOnce();
	});

	it('laisse remonter les autres refus', async () => {
		const { notion, store } = setup();
		notion.fail({ status: 403, code: 'restricted_resource' });

		await expect(store.get(fakeId(1))).rejects.toBeInstanceOf(DataError);
	});
});
