import { describe, expect, it, vi } from 'vitest';
import { PRIORITIES, STATUSES } from '../../../src/modules/tasks/domain/task.js';
import { fakeId } from '../../support/fakeNotion.js';
import { setup } from './support.js';

const paragraph = (content: string) => ({
	type: 'paragraph',
	paragraph: { rich_text: [{ type: 'text', text: { content } }] }
});

describe('checkSchema', () => {
	it('ne signale rien quand tout y est', async () => {
		const { store } = setup();

		await expect(store.checkSchema()).resolves.toEqual([]);
	});

	it('nomme un champ renommé', async () => {
		const { notion, store } = setup();
		notion.renameProperty('Priorité', 'Importance');

		await expect(store.checkSchema()).resolves.toEqual(['Priorité']);
	});

	it('nomme un champ du mauvais type', async () => {
		const { notion, store } = setup();
		notion.state.schema.Project = { id: 'proj', type: 'multi_select' };

		await expect(store.checkSchema()).resolves.toEqual(['Project']);
	});

	it('nomme les options absentes', async () => {
		const { notion, store } = setup();
		const without = (all: readonly string[], name: string) => all.filter((item) => item !== name);
		notion.state.schema.Status = {
			id: 'stat',
			type: 'status',
			options: without(STATUSES, 'Rediger')
		};
		notion.state.schema.Priorité = {
			id: 'prio',
			type: 'select',
			options: without(PRIORITIES, 'Urgente')
		};

		await expect(store.checkSchema()).resolves.toEqual(['Status : Rediger', 'Priorité : Urgente']);
	});
});

describe('getDescription', () => {
	it('rend le texte des blocs de premier niveau', async () => {
		const { notion, store } = setup();
		const page = notion.addTask(
			{},
			{
				blocks: [
					paragraph('Un'),
					{ type: 'divider', divider: {} },
					{ type: 'to_do', to_do: { rich_text: [{ type: 'text', text: { content: 'Deux' } }] } }
				]
			}
		);

		await expect(store.getDescription(page.id)).resolves.toBe('Un\nDeux');
	});

	it('coupe à 1000 caractères et cesse de lire', async () => {
		const { notion, store } = setup();
		const blocks = Array.from({ length: 300 }, () => paragraph('a'.repeat(20)));
		const page = notion.addTask({}, { blocks });

		const text = await store.getDescription(page.id);

		expect(text).toHaveLength(1000);
		expect(notion.requests).toHaveLength(1);
	});

	it("lit la suite tant que le compte n'y est pas", async () => {
		const { notion, store } = setup();
		const blocks = Array.from({ length: 150 }, () => paragraph('a'));
		const page = notion.addTask({}, { blocks });

		await expect(store.getDescription(page.id)).resolves.toHaveLength(299);
		expect(notion.requests).toHaveLength(2);
	});
});

describe('listPoles et listMembers', () => {
	it('rend tous les pôles, sans ceux de la corbeille', async () => {
		const { notion, store } = setup();
		for (let index = 0; index < 101; index += 1) {
			notion.addPole(`Pôle ${String(index)}`);
		}
		notion.addPole('Ancien').inTrash = true;

		const poles = await store.listPoles();

		expect(poles).toHaveLength(101);
		expect(poles[0]).toEqual({ id: expect.any(String), name: 'Pôle 0' });
	});

	it('rend les personnes seulement, sans adresse', async () => {
		const { notion, store } = setup();
		notion.state.users = [
			{ id: fakeId(1), type: 'person', name: 'Alice', email: 'alice@example.test' },
			{ id: fakeId(2), type: 'bot', name: 'Robot' },
			{ id: fakeId(3), type: 'person', name: null },
			...Array.from({ length: 100 }, (_, index) => ({
				id: fakeId(10 + index),
				type: 'person' as const,
				name: 'Autre'
			}))
		];

		const members = await store.listMembers();

		expect(members).toHaveLength(102);
		expect(members.slice(0, 2)).toEqual([
			{ id: fakeId(1), name: 'Alice' },
			{ id: fakeId(3), name: fakeId(3) }
		]);
		expect(JSON.stringify(members)).not.toContain('@');
	});
});

describe('journaux du SDK', () => {
	it("n'écrit rien sur la console", async () => {
		const spies = (['log', 'warn', 'error', 'info', 'debug'] as const).map((method) =>
			vi.spyOn(console, method).mockImplementation(() => undefined)
		);
		const { notion, store } = setup();
		notion.fail({ status: 400, code: 'validation_error' });

		await expect(store.listAll()).rejects.toThrow();

		expect(spies.flatMap((spy) => spy.mock.calls)).toEqual([]);
		vi.restoreAllMocks();
	});
});
