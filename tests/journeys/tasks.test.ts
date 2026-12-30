/*
 * Les parcours sur le bot entier (voir `support/journey.ts`). Chacun finit en vérifiant
 * qu'aucun titre, description, message ou nom n'est sorti de Discord et de Notion.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { idOf, last, prefilled } from '../support/createHarness.js';
import { ADA, BOB, createWorld, CYD, PEOPLE, settle } from '../support/journey.js';

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

/** Un lundi, à 8 h à Paris. */
const MONDAY = '2026-12-28T07:00:00Z';

type World = Awaited<ReturnType<typeof createWorld>>;

const writes = (world: World) =>
	world.notion.requests.filter(({ method, path }) => method === 'POST' && path === 'pages').length;

describe("du message à l'archivage", () => {
	const HEADLINE = 'Quetzal : relancer le partenaire';
	const REST = 'ornithorynque, le reste du message';
	const DESCRIPTION = 'Axolotl, le détail à ne pas oublier';
	const contents = ['quetzal', 'ornithorynque', 'axolotl'];

	async function createFromMessage(world: World) {
		const opened = await world.onMessage(ADA.discordId, `${HEADLINE}\n${REST}`);
		const modal = world.shownModal(opened);
		expect(prefilled(modal)).toMatchObject({ title: HEADLINE, description: '' });
		return world.submit(ADA.discordId, modal, {
			description: DESCRIPTION,
			assignees: [BOB.discordId],
			due: 'demain',
			priority: ['Haute']
		});
	}

	it('crée, affiche, rappelle, termine puis archive sept jours après', async () => {
		const world = await createWorld(MONDAY);
		await world.setUp();

		const confirmation = await createFromMessage(world);
		expect(last(confirmation).content).toContain('Tâche créée');

		const page = world.page(HEADLINE);
		expect(page.values).toMatchObject({
			Status: 'Pas commencée',
			Assignés: [BOB.notionId],
			Deadline: { start: '2026-12-29' },
			Priorité: 'Haute'
		});
		const body = JSON.stringify(page.blocks);
		expect(body).toContain(DESCRIPTION);
		expect(body).toContain('https://discord.com/channels/');
		expect(body).not.toContain('ornithorynque');
		// Le pôle n'est pas choisi depuis un salon sans tableau : le menu le propose.
		await world.pick(ADA.discordId, idOf(last(confirmation), 'tasks:pole'), world.pole.id);
		expect(page.values.Project).toEqual([world.pole.id]);
		await world.minutes();
		expect(world.boardText()).toContain(HEADLINE);
		expect(world.boardText()).not.toContain('https://');

		// Confiée par quelqu'un d'autre : un message privé aussitôt, avec le lien.
		expect(world.inbox(BOB.discordId)).toHaveLength(1);
		expect(world.inbox(BOB.discordId)[0]).toContain('https://www.notion.so/');

		await world.jumpTo('2026-12-28T08:00:00Z');
		const reminder = world.inbox(BOB.discordId)[1];
		expect(reminder).toContain('Tes rappels');
		expect(reminder).toContain(HEADLINE);
		expect(reminder).toContain('demain');
		expect(reminder).toContain('https://www.notion.so/');
		expect(world.inbox(ADA.discordId)).toEqual([]);

		const card = await world.card(BOB.discordId, page.id);
		expect(JSON.stringify(last(card).embeds)).toContain(DESCRIPTION);
		await world.click(BOB.discordId, `tasks:status:${page.id}:Terminée`);
		expect(page.values.Status).toBe('Terminée');
		await world.minutes();
		expect(world.boardText()).not.toContain(HEADLINE);

		// Six jours après, rien ; au septième, archivée.
		await world.jumpTo('2027-01-03T05:00:00Z', 3);
		expect(page.values.Status).toBe('Terminée');
		await world.jumpTo('2027-01-04T05:00:00Z', 3);
		expect(page.values.Status).toBe('Archivée');
		expect(world.inbox(BOB.discordId)).toHaveLength(2);

		const actions = world.audit().map(({ actor_id: actor, action }) => `${actor} ${action}`);
		expect(actions).toEqual(
			expect.arrayContaining([
				`${ADA.discordId} account.link`,
				`${ADA.discordId} task.create`,
				`${BOB.discordId} task.status`,
				'system task.status'
			])
		);
		expect(world.audit().every(({ result }) => result === 'success')).toBe(true);
		expect(world.alerts()).toEqual([]);
		world.expectNoContent(contents);
	});
});

describe('Notion en panne puis rétabli', () => {
	const EXISTING = 'Capybara : préparer le budget';
	const RENAMED = 'Capybara : budget revu';
	const TYPED = 'Narval : réserver la salle';
	const contents = ['capybara', 'narval'];
	const OUTAGE = { status: 503 };

	it("lit avec l'heure des données, ne double aucune création et reprend", async () => {
		const world = await createWorld(MONDAY);
		await world.setUp();
		const page = world.notion.addTask({
			Nom: EXISTING,
			Assignés: [ADA.notionId],
			Project: [world.pole.id],
			Deadline: { start: '2026-12-28' }
		});
		await world.minutes();
		expect(world.boardText()).toContain(EXISTING);

		world.notion.down(OUTAGE);
		await world.minutes(3);
		expect(world.boardText()).toContain('Notion ne répond pas : données du');
		expect(world.alerts()).toHaveLength(1);
		expect(world.alerts()[0]).toContain('tasks/lecture');
		const list = await world.slash(ADA.discordId, 'taches');
		expect(JSON.stringify(last(list))).toContain(EXISTING);
		expect(JSON.stringify(last(list))).toContain('Notion ne répond pas');

		const before = writes(world);
		const opened = await world.slash(ADA.discordId, 'tache');
		const failed = await world.submit(ADA.discordId, world.shownModal(opened), { title: TYPED });
		expect(last(failed).content).toContain('Notion ne répond pas');
		// Une création n'est jamais relancée seule.
		expect(writes(world)).toBe(before + 1);
		await world.card(ADA.discordId, page.id);
		const status = await world.click(ADA.discordId, `tasks:status:${page.id}:Terminée`);
		expect(last(status).content).toContain('Notion ne répond pas');
		expect(page.values.Status).toBe('En cours');

		// Rétabli, avec un changement fait entre-temps dans Notion.
		world.notion.down();
		page.values.Nom = RENAMED;
		page.lastEdited = world.notion.state.now().toISOString();
		await world.minutes(2);
		expect(world.boardText()).toContain(RENAMED);
		expect(world.boardText()).not.toContain('Notion ne répond pas');

		const reopened = await world.click(ADA.discordId, idOf(last(failed), 'tasks:retry'));
		const modal = world.shownModal(reopened);
		expect(prefilled(modal)).toMatchObject({ title: TYPED });
		const done = await world.submit(ADA.discordId, modal);
		expect(last(done).content).toContain('Tâche créée');
		world.page(TYPED);

		// Une panne à l'heure des rappels : deux heures d'attente, puis les données datées.
		await world.jumpTo('2026-12-28T07:50:00Z');
		world.notion.down(OUTAGE);
		await world.jumpTo('2026-12-28T08:00:00Z', 5);
		expect(world.inbox(ADA.discordId)).toEqual([]);
		await world.jumpTo('2026-12-28T10:05:00Z', 3);
		expect(world.inbox(ADA.discordId)).toHaveLength(1);
		const [reminder] = world.inbox(ADA.discordId);
		expect(reminder).toContain('Notion ne répond pas : ces données datent de');
		expect(reminder).toContain(RENAMED);

		world.notion.down();
		await world.minutes(3);
		expect(world.inbox(ADA.discordId)).toHaveLength(1);
		// Une alerte par panne et par fonction touchée, et aucune autre.
		expect(world.alerts().map((alert) => /Source : `(.*)`/.exec(alert)?.[1])).toEqual([
			'tasks/lecture',
			'tasks/create',
			'tasks/fiche',
			'tasks/status',
			'tasks/lecture',
			'tasks/envoi-rappels'
		]);
		world.expectNoContent(contents);
	});
});

describe('redémarrage au milieu des rappels', () => {
	const contents = ['okapi'];

	async function prepared() {
		const world = await createWorld(MONDAY);
		await world.setUp();
		for (const { notionId, name } of PEOPLE) {
			world.notion.addTask({
				Nom: `Okapi de ${String(PEOPLE.findIndex((one) => one.name === name))}`,
				Assignés: [notionId],
				Deadline: { start: '2026-12-28' }
			});
		}
		await world.minutes();
		return world;
	}

	const received = (world: World) => PEOPLE.map(({ discordId }) => world.inbox(discordId).length);

	it("un arrêt demandé finit l'envoi en cours ; le reste part au redémarrage, sans doublon", async () => {
		const world = await prepared();
		const gate = world.server.dm(BOB.discordId).hold();

		await world.jumpTo('2026-12-28T08:00:00Z');
		expect(received(world)).toEqual([1, 0, 0]);
		const { app, exit } = world;
		const stopped = app.stop();
		await settle();
		expect(exit).not.toHaveBeenCalled();
		gate.release();
		await stopped;
		expect(exit).toHaveBeenCalledWith(0);
		expect(received(world)).toEqual([1, 1, 0]);

		await world.restart();
		await world.minutes(3);

		expect(received(world)).toEqual([1, 1, 1]);
		expect(world.alerts()).toEqual([]);
		world.expectNoContent(contents);
	});

	it('après un arrêt brutal, rien ne part deux fois : un envoi en cours est perdu', async () => {
		const world = await prepared();
		world.server.dm(BOB.discordId).hold();
		await world.jumpTo('2026-12-28T08:00:00Z');
		expect(received(world)).toEqual([1, 0, 0]);

		// Le processus meurt : ses minuteurs avec lui, et la requête n'aboutit jamais.
		const diedAt = new Date();
		vi.clearAllTimers();
		// `clearAllTimers` remet aussi l'horloge à la date réelle.
		vi.setSystemTime(diedAt);
		await world.restart();
		await world.minutes(3);

		expect(received(world)).toEqual([1, 0, 1]);
		expect(world.server.dm(CYD.discordId).attempts).toHaveLength(1);
		expect(world.inbox(ADA.discordId)).toHaveLength(1);
		world.expectNoContent(contents);
	});
});

describe('redémarrage pendant une panne de Notion', () => {
	const TITLE = 'Tamanoir : payer la facture';

	it('reprend seul quand Notion revient : une alerte, un tableau, un rappel', async () => {
		const world = await createWorld(MONDAY);
		await world.setUp();
		world.notion.addTask({
			Nom: TITLE,
			Assignés: [ADA.notionId],
			Project: [world.pole.id],
			Deadline: { start: '2026-12-28' }
		});
		await world.minutes();
		expect(world.boardText()).toContain(TITLE);
		world.board.edit.mockClear();

		world.notion.down({ status: 503 });
		await world.app.stop();
		await world.restart();
		await world.minutes(20);

		const refused = await world.slash(ADA.discordId, 'taches');
		expect(last(refused).content).toContain('Un service ne répond pas');
		expect(world.alerts()).toHaveLength(1);
		expect(world.alerts()[0]).toContain('Source : `module/tasks`');
		expect(world.board.edit).not.toHaveBeenCalled();

		// L'essai suivant vient 15 minutes au plus après le retour de Notion.
		world.notion.down();
		await world.minutes(15);
		const list = await world.slash(ADA.discordId, 'taches');
		expect(JSON.stringify(last(list))).toContain(TITLE);
		expect(world.board.edit).toHaveBeenCalledOnce();
		expect(world.board.messages.size).toBe(1);

		// 9 h : le rappel du jour part, une fois.
		await world.minutes(30);
		expect(world.inbox(ADA.discordId)).toHaveLength(1);
		expect(world.alerts()).toHaveLength(1);
		expect(world.logs.output()).toContain('module démarré après un échec');
		await world.app.stop();
		expect(vi.getTimerCount()).toBe(0);
		world.expectNoContent(['tamanoir']);
	});
});
