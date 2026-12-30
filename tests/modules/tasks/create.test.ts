/* La création d'une tâche depuis Discord, à travers le vrai routeur. */

import { describe, expect, it } from 'vitest';
import { TransientError } from '../../../src/core/errors.js';
import { OTHER_POLE, POLE } from '../../support/boards.js';
import {
	ACTOR,
	createCreateHarness,
	idOf,
	last,
	OTHER,
	PLAIN_CHANNEL,
	prefilled,
	shownModal,
	STRANGER
} from '../../support/createHarness.js';
import { task } from '../../support/memoryStore.js';

const RETRY = 'tasks:retry:';
const NO_PING = { parse: [] };

describe('/tache', () => {
	it('crée avec le seul titre, dans le pôle du salon', async () => {
		const h = await createCreateHarness();
		const fake = await h.slash({ titre: 'Relancer le partenaire' });

		expect(h.created()).toEqual([
			{ title: 'Relancer le partenaire', assigneeIds: [], poleIds: [POLE.id] }
		]);
		expect(fake.deferReply).toHaveBeenCalledBefore(fake.followUp);
		expect(fake.sent).toEqual([expect.objectContaining({ private: true })]);
		const sent = last(fake);
		expect(sent.content).toContain('Tâche créée : Relancer le partenaire');
		expect(sent.content).toContain('Échéance : aucune');
		expect(sent.content).toContain('Assignés : personne');
		expect(sent.content).toContain(`Pôle : ${POLE.name}`);
		expect(sent.content).toContain('Priorité : aucune');
		expect(sent.allowedMentions).toEqual(NO_PING);
		expect(sent.components.map(({ custom_id }) => custom_id)).toEqual([
			'tasks:card:new-1',
			'tasks:modify:new-1'
		]);
		expect(h.entries.at(-1)).toMatchObject({ actorId: ACTOR, action: 'task.create' });
	});

	it('crée avec toutes les options et le titre échappé', async () => {
		const h = await createCreateHarness();
		const fake = await h.slash({
			titre: '<@123> **urgent**',
			assigne: OTHER,
			echeance: 'vendredi',
			priorite: 'Haute',
			pole: OTHER_POLE.id
		});

		expect(h.created()).toEqual([
			{
				title: '<@123> **urgent**',
				assigneeIds: ['notion-ada'],
				due: '2026-12-25',
				priority: 'Haute',
				poleIds: [OTHER_POLE.id]
			}
		]);
		const { content } = last(fake);
		expect(content).toContain('Tâche créée : \\<@123\\> \\*\\*urgent\\*\\*');
		expect(content).toContain('Échéance : vendredi 25 décembre 2026');
		expect(content).toContain(`Assignés : <@${OTHER}>`);
		expect(content).toContain('Priorité : 🔴 Haute');
	});

	it("propose de choisir le pôle si le salon n'en a pas, tâche déjà créée", async () => {
		const h = await createCreateHarness();
		const fake = await h.slash({ titre: 'Sans pôle' }, PLAIN_CHANNEL);

		expect(h.created()).toHaveLength(1);
		const sent = last(fake);
		expect(sent.content).toContain('Pôle : aucun');
		const menu = sent.components.find(({ custom_id }) => custom_id === 'tasks:pole:new-1');
		expect(menu?.options?.map(({ value }) => value)).toEqual([OTHER_POLE.id, POLE.id]);

		const chosen = await h.choose('tasks:pole:new-1', POLE.id);
		expect(chosen.deferUpdate).toHaveBeenCalledBefore(chosen.editReply);
		expect(h.store.calls.filter(({ method }) => method === 'update')).toEqual([
			{ method: 'update', args: ['new-1', { poleIds: [POLE.id] }] }
		]);
		const after = last(chosen);
		expect(after.content).toContain(`Pôle : ${POLE.name}`);
		expect(after.components.map(({ custom_id }) => custom_id)).toEqual([
			'tasks:card:new-1',
			'tasks:modify:new-1'
		]);
	});

	it('garde les pôles donnés entre-temps à la tâche, même pas encore relus', async () => {
		const h = await createCreateHarness();
		await h.slash({ titre: 'Sans pôle' }, PLAIN_CHANNEL);
		h.store.edit('new-1', { poleIds: [OTHER_POLE.id] });
		// Le cache ne l'a pas encore lu : seule la relecture du service le voit.
		await h.choose('tasks:pole:new-1', POLE.id);
		expect(h.store.calls.at(-1)).toMatchObject({
			args: ['new-1', { poleIds: [OTHER_POLE.id, POLE.id] }]
		});
	});

	it('refuse une page ou un pôle inconnus sans appeler Notion', async () => {
		const h = await createCreateHarness({ tasks: [task('page')] });

		const unknownPage = await h.choose('tasks:pole:ailleurs', POLE.id);
		const unknownPole = await h.choose('tasks:pole:page', 'pole-disparu');

		expect(last(unknownPage).content).toContain("n'existe plus");
		expect(last(unknownPole).content).toContain("Ce pôle n'existe plus");
		expect(h.store.count('update')).toBe(0);
		expect(h.store.count('get')).toBe(0);
	});

	it("dit que la tâche n'existe plus si elle disparaît avant le choix", async () => {
		const h = await createCreateHarness({ tasks: [task('page')] });
		h.store.trash('page');

		const fake = await h.choose('tasks:pole:page', POLE.id);
		expect(last(fake).content).toContain("n'existe plus");
		expect(fake.sent.at(-1)?.private).toBe(true);
	});

	it('limite le menu à 25 pôles et renvoie à « Modifier » au-delà', async () => {
		const h = await createCreateHarness();
		for (let index = 0; index < 24; index += 1) {
			h.store.directory.poles.push({ id: `p${String(index)}`, name: `Pôle ${String(index)}` });
		}
		// Le lendemain après 4 h, la lecture est complète : les pôles sont relus.
		h.clock.now = new Date('2026-12-24T12:00:00Z');
		await h.job('sync');
		const sent = last(await h.slash({ titre: 'Sans pôle' }, PLAIN_CHANNEL));

		const menu = sent.components.find(({ custom_id }) => custom_id.startsWith('tasks:pole:'));
		expect(menu?.options).toHaveLength(25);
		expect(sent.content).toContain('« Modifier »');
	});

	it('ignore un pôle inconnu, et le dit', async () => {
		const h = await createCreateHarness();
		const sent = last(await h.slash({ titre: 'Titre', pole: 'inventé' }));

		expect(h.created()).toEqual([{ title: 'Titre', assigneeIds: [], poleIds: [] }]);
		expect(sent.content).toContain('Je ne connais pas le pôle donné');
		expect(idOf(sent, 'tasks:pole:')).toBe('tasks:pole:new-1');
	});

	it('montre la date comprise pendant la saisie de « vendredi »', async () => {
		const h = await createCreateHarness();

		expect(await h.suggest('echeance', 'vendredi')).toEqual([
			{ name: 'vendredi 25 décembre 2026', value: '2026-12-25' }
		]);
		expect(await h.suggest('echeance', 'bientôt')).toEqual([]);
		expect(await h.suggest('echeance', '')).toEqual([]);
		expect(h.store.count('create')).toBe(0);
	});

	it('propose les pôles sans tenir compte des accents', async () => {
		const h = await createCreateHarness();

		expect(await h.suggest('pole', 'tresor')).toEqual([{ name: POLE.name, value: POLE.id }]);
		expect(await h.suggest('pole', '')).toHaveLength(2);
	});
});

describe('saisie à corriger', () => {
	it('rouvre le formulaire rempli après une date invalide ou un assigné non associé', async () => {
		const h = await createCreateHarness();
		const fake = await h.slash({
			titre: 'Préparer le budget',
			assigne: STRANGER,
			echeance: 'un jour',
			priorite: 'Basse'
		});

		expect(h.created()).toEqual([]);
		const refusal = last(fake);
		expect(fake.sent).toEqual([expect.objectContaining({ private: true })]);
		expect(refusal.content).toContain("l'échéance");
		expect(refusal.content).toContain(`<@${STRANGER}>`);
		expect(refusal.content).toContain('/compte associer');
		expect(refusal.allowedMentions).toEqual(NO_PING);

		const retry = await h.click(idOf(refusal, RETRY));
		expect(prefilled(shownModal(retry))).toEqual({
			title: 'Préparer le budget',
			description: '',
			assignees: [STRANGER],
			due: 'un jour',
			priority: ['Basse']
		});

		// Refermé sans envoi : le même bouton le rouvre.
		const again = await h.click(idOf(refusal, RETRY));
		expect(shownModal(again).toJSON().custom_id).toBe(shownModal(retry).toJSON().custom_id);

		// Envoyé tel quel : toujours refusé, et la saisie reste.
		const second = last(await h.submit(shownModal(again)));
		expect(second.content).toContain('/compte associer');
		const third = await h.click(idOf(second, RETRY));
		const done = await h.submit(shownModal(third), { assignees: [OTHER], due: 'demain' });
		expect(last(done).content).toContain('Tâche créée');
		expect(h.created()).toEqual([
			{
				title: 'Préparer le budget',
				assigneeIds: ['notion-ada'],
				due: '2026-12-24',
				priority: 'Basse',
				poleIds: [POLE.id]
			}
		]);

		// Déjà envoyée : un message clair, pas de second formulaire.
		const late = await h.click(idOf(second, RETRY));
		expect(late.showModal).not.toHaveBeenCalled();
		expect(last(late).content).toContain("n'est plus disponible");
	});

	it('dit après 15 minutes que la saisie est perdue', async () => {
		const h = await createCreateHarness();
		const refusal = last(await h.slash({ titre: 'Titre', echeance: 'hier' }));
		h.clock.now = new Date(h.clock.now.getTime() + 15 * 60_000);

		const late = await h.click(idOf(refusal, RETRY));
		expect(late.showModal).not.toHaveBeenCalled();
		expect(last(late).content).toContain("n'est plus disponible");
		expect(late.sent).toEqual([expect.objectContaining({ private: true })]);
	});

	it("ne rouvre pas la saisie d'une autre personne", async () => {
		const h = await createCreateHarness();
		const refusal = last(await h.slash({ titre: 'Titre', echeance: 'hier' }));

		const other = await h.click(idOf(refusal, RETRY), OTHER);
		expect(other.showModal).not.toHaveBeenCalled();
	});

	it("garde la saisie d'un formulaire envoyé trop tard, sans rien créer", async () => {
		const h = await createCreateHarness();
		const button = await h.click(`tasks:new:${POLE.id}`);
		h.clock.now = new Date(h.clock.now.getTime() + 16 * 60_000);

		const sent = last(await h.submit(shownModal(button), { title: 'Longue saisie' }));
		expect(h.created()).toEqual([]);
		expect(sent.content).toContain("n'est plus disponible");
		const retry = await h.click(idOf(sent, RETRY));
		expect(prefilled(shownModal(retry))).toMatchObject({ title: 'Longue saisie' });
	});

	it('dit que Notion ne répond pas et rend la saisie, sans relancer', async () => {
		const h = await createCreateHarness();
		h.store.fail('create', new TransientError('Notion indisponible'));
		const sent = last(await h.slash({ titre: 'Titre', echeance: '15/01' }));

		expect(h.store.count('create')).toBe(1);
		expect(sent.content).toContain('Notion ne répond pas');
		expect(sent.content).toContain('existe peut-être déjà');
		expect(sent.content).toContain('/taches');
		expect(h.entries.at(-1)).toMatchObject({ action: 'task.create', result: 'failure' });
		const retry = await h.click(idOf(sent, RETRY));
		expect(prefilled(shownModal(retry))).toMatchObject({ title: 'Titre', due: '15/01' });
		expect(h.store.count('create')).toBe(1);
	});

	it('fait de même après un formulaire envoyé', async () => {
		const h = await createCreateHarness();
		const button = await h.click(`tasks:new:${POLE.id}`);
		h.store.fail('create', new TransientError('Notion indisponible'));
		const fake = await h.submit(shownModal(button), { title: 'Titre' });

		expect(fake.deferReply).toHaveBeenCalledBefore(fake.followUp);
		const retry = await h.click(idOf(last(fake), RETRY));
		expect(prefilled(shownModal(retry))).toMatchObject({ title: 'Titre' });
	});
});
