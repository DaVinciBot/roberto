import { describe, expect, it } from 'vitest';
import { DataError, TransientError } from '../../../src/core/errors.js';
import { fakeId, type FakeNotion } from '../../support/fakeNotion.js';
import { setup } from './support.js';

const LINK = 'https://discord.example.test/channels/1/2/3';
const task = { title: 'Nouvelle', assigneeIds: [], poleIds: [] };

type Properties = Record<string, object>;

describe('create', () => {
	it('crée la page avec ses champs et rend la tâche', async () => {
		const { notion, store } = setup();
		notion.state.users = [{ id: fakeId(1), type: 'person', name: 'Alice' }];
		const pole = notion.addPole('Pôle');

		const created = await store.create({
			title: 'Nouvelle',
			assigneeIds: [fakeId(1)],
			poleIds: [pole.id],
			due: '2026-12-31',
			priority: 'Basse'
		});

		expect(created).toMatchObject({
			title: 'Nouvelle',
			status: 'Pas commencée',
			assigneeIds: [fakeId(1)],
			poleIds: [pole.id],
			due: { start: '2026-12-31' },
			priority: 'Basse'
		});
		expect(notion.state.pages.has(created.id)).toBe(true);
	});

	it('découpe une longue description et finit par le lien', async () => {
		const { notion, store } = setup();

		const created = await store.create({
			...task,
			description: 'é'.repeat(3000),
			sourceUrl: LINK
		});

		const blocks = notion.state.pages.get(created.id)?.blocks;
		expect(blocks).toHaveLength(3);
		expect(JSON.stringify(blocks?.at(-1))).toContain(`"link":{"url":"${LINK}"}`);
	});

	it.each([
		['un 503', { status: 503 }],
		['un 429', { status: 429, code: 'rate_limited', retryAfter: '1' }],
		['un réseau coupé', { thrown: new TypeError('fetch failed') }],
		['un délai dépassé', { thrown: new DOMException('délai', 'TimeoutError') }]
	])("n'essaie qu'une fois après %s", async (_, failure) => {
		const { notion, store, sleep } = setup();
		notion.fail(failure);

		await expect(store.create(task)).rejects.toBeInstanceOf(TransientError);
		expect(notion.requests).toHaveLength(1);
		expect(sleep).not.toHaveBeenCalled();
	});
});

describe('create, page créée mais illisible', () => {
	/** Retouche la réponse de la création, une fois la page écrite. */
	function altered(change: (properties: Properties, fake: FakeNotion) => void) {
		const context: ReturnType<typeof setup> = setup(async (input, init) => {
			const response = await context.notion.fetch(input, init);
			const url = input instanceof Request ? input.url : input.toString();
			if (!url.endsWith('/v1/pages')) {
				return response;
			}
			const page = (await response.json()) as { properties: Properties };
			change(page.properties, context.notion);
			return new Response(JSON.stringify(page), response);
		});
		return context;
	}

	it.each<[string, (properties: Properties, fake: FakeNotion) => void]>([
		['un statut inconnu', (properties) => Object.assign(properties.Status ?? {}, { status: null })],
		[
			"la suite d'un champ injoignable",
			(properties, fake) => {
				Object.assign(properties.Project ?? {}, { has_more: true });
				fake.fail({ status: 503 }, { status: 503 }, { status: 503 });
			}
		]
	])('le dit après %s', async (_, change) => {
		const { notion, store } = altered(change);

		const error: unknown = await store.create(task).catch((thrown: unknown) => thrown);

		expect(error).toBeInstanceOf(DataError);
		const [pageId] = notion.state.pages.keys();
		expect(error).toMatchObject({ code: 'created_unreadable', pageId });
		// La cause dit si la relecture a seulement manqué de réponse.
		expect(error).toHaveProperty('cause', expect.any(Error));
		expect(notion.state.pages.size).toBe(1);
	});
});

describe('update', () => {
	it("n'envoie que le champ changé", async () => {
		const { notion, store } = setup();
		const page = notion.addTask({ Priorité: 'Haute' });

		const updated = await store.update(page.id, { title: 'Renommée' });

		expect(updated).toMatchObject({ title: 'Renommée', priority: 'Haute' });
		expect(Object.keys(notion.requests[0]?.body?.properties as object)).toEqual(['Nom']);
	});

	it("vide l'échéance et la priorité", async () => {
		const { notion, store } = setup();
		const page = notion.addTask({ Priorité: 'Haute', Deadline: { start: '2026-12-31' } });

		const updated = await store.update(page.id, { due: null, priority: null });

		expect(updated).not.toHaveProperty('due');
		expect(updated).not.toHaveProperty('priority');
	});

	it("garde l'heure et la fin de l'échéance", async () => {
		const { notion, store } = setup();
		const page = notion.addTask();
		const due = { start: '2026-12-28T09:30:00.000+01:00', end: '2026-12-31' };

		await expect(store.update(page.id, { due })).resolves.toMatchObject({ due });
	});

	it('réessaie : écrire deux fois les mêmes valeurs ne change rien', async () => {
		const { notion, store } = setup();
		const page = notion.addTask();
		notion.fail({ status: 503 }, { status: 503 });

		await expect(store.update(page.id, { status: 'Terminée' })).resolves.toMatchObject({
			status: 'Terminée'
		});
		expect(notion.requests).toHaveLength(3);
	});
});

describe('faux Notion : écritures refusées', () => {
	it.each([
		['une échéance non ISO', { due: { start: '31/12/2026' } }],
		['une fin non ISO', { due: { start: '2026-12-31', end: 'demain' } }],
		['un pôle inconnu', { poleIds: [fakeId(999)] }],
		['une personne inconnue', { assigneeIds: [fakeId(999)] }]
	])('refuse %s', async (_, changes) => {
		const { notion, store } = setup();
		const page = notion.addTask();

		await expect(store.update(page.id, changes)).rejects.toMatchObject({
			code: 'validation_error'
		});
	});

	it('refuse une clé de date inconnue', async () => {
		const { notion, store } = setup();
		const page = notion.addTask();
		const due = { start: '2026-12-31', fin: '2027-01-01' };

		await expect(store.update(page.id, { due })).rejects.toMatchObject({
			code: 'validation_error'
		});
	});
});

describe('relances des lectures', () => {
	it("attend Retry-After, puis le délai s'allonge sans lui", async () => {
		const { notion, store, sleep } = setup();
		notion.fail({ status: 429, code: 'rate_limited', retryAfter: '7' }, { status: 502 });

		await expect(store.listAll()).resolves.toEqual([]);
		expect(sleep.mock.calls).toEqual([[7000], [2000]]);
		expect(notion.requests).toHaveLength(3);
	});

	it("plafonne l'attente à une minute", async () => {
		const { notion, store, sleep } = setup();
		notion.fail({ status: 529, code: 'service_overload', retryAfter: '3600' });

		await store.listAll();

		expect(sleep).toHaveBeenCalledExactlyOnceWith(60_000);
	});

	it('abandonne après trois essais', async () => {
		const { notion, store } = setup();
		const failure = { status: 500, code: 'internal_server_error' };
		notion.fail(failure, failure, failure);

		await expect(store.listAll()).rejects.toMatchObject({
			name: 'TransientError',
			code: 'internal_server_error'
		});
		expect(notion.requests).toHaveLength(3);
	});

	it('réessaie après un réseau coupé', async () => {
		const { notion, store } = setup();
		notion.fail({ thrown: new TypeError('fetch failed') });

		await expect(store.listAll()).resolves.toEqual([]);
		expect(notion.requests).toHaveLength(2);
	});

	it.each([
		['un 400', { status: 400, code: 'validation_error' }, 'DataError'],
		['un 401', { status: 401, code: 'unauthorized' }, 'DataError'],
		['un conflit', { status: 409, code: 'conflict_error' }, 'TransientError'],
		['un accès bloqué', { status: 429, code: 'public_api_request_blocked' }, 'TransientError']
	])('ne réessaie pas après %s', async (label, failure, name) => {
		const { notion, store } = setup();
		if (label === 'un accès bloqué') {
			notion.fail({ ...failure, code: 'rate_limited', reason: failure.code });
		} else {
			notion.fail(failure);
		}

		await expect(store.listAll()).rejects.toMatchObject({ name });
		expect(notion.requests).toHaveLength(1);
	});

	it('donne un signal de délai à chaque requête', async () => {
		const { notion, store } = setup();
		const page = notion.addTask();

		await store.listAll();
		await store.update(page.id, { title: 'x' });
		await store.create(task);

		expect(notion.requests.every((request) => request.signal instanceof AbortSignal)).toBe(true);
	});

	it('ne laisse sortir ni titre ni message de Notion', async () => {
		const { notion, store, output } = setup();
		const failure = { status: 503 };
		notion.fail(failure, failure, failure);

		const error: unknown = await store.listAll().catch((thrown: unknown) => thrown);

		expect(JSON.stringify([String(error), error])).not.toContain('confidentiel');
		expect(output()).not.toContain('confidentiel');
	});
});
