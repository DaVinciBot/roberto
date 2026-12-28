/* La saisie rendue : ce que la création fait quand elle n'aboutit pas. */

import { describe, expect, it } from 'vitest';
import { DataError } from '../../../src/core/errors.js';
import { OTHER_POLE, POLE } from '../../support/boards.js';
import {
	BOARD_CHANNEL,
	createCreateHarness,
	idOf,
	last,
	PLAIN_CHANNEL,
	prefilled,
	shownModal
} from '../../support/createHarness.js';

const RETRY = 'tasks:retry:';

type Harness = Awaited<ReturnType<typeof createCreateHarness>>;

const wait = (h: Harness, minutes: number): void => {
	h.clock.now = new Date(h.clock.now.getTime() + minutes * 60_000);
};

describe('« Réessayer »', () => {
	it('redonne 15 minutes à la saisie rouverte, pôle et lien compris', async () => {
		const h = await createCreateHarness();
		const opened = await h.onMessage({ content: 'Titre', channelId: BOARD_CHANNEL });
		const refused = last(await h.submit(shownModal(opened), { due: 'un jour' }));
		wait(h, 14);
		const retry = await h.click(idOf(refused, RETRY));
		wait(h, 2);
		await h.submit(shownModal(retry), { due: 'demain' });

		expect(h.created()).toEqual([
			expect.objectContaining({
				poleIds: [POLE.id],
				sourceUrl: `https://discord.com/channels/1000/${BOARD_CHANNEL}/123456789012345678`
			})
		]);
	});

	it('ne dit rien de faux quand un formulaire de trop a évincé la saisie', async () => {
		const h = await createCreateHarness();
		const refused = last(await h.slash({ titre: 'Titre', echeance: 'hier' }));
		for (let opened = 0; opened < 5; opened += 1) {
			await h.click(`tasks:new:${OTHER_POLE.id}`);
		}

		const sent = last(await h.click(idOf(refused, RETRY)));
		expect(sent.content).toContain("n'est plus disponible");
		expect(sent.content).not.toMatch(/envoyée|15 minutes|expiré/);
	});

	it("ne dit rien de faux pour un formulaire dont la saisie n'est plus là", async () => {
		const h = await createCreateHarness();
		const button = await h.click(`tasks:new:${POLE.id}`);
		for (let opened = 0; opened < 5; opened += 1) {
			await h.click(`tasks:new:${OTHER_POLE.id}`);
		}

		const sent = last(await h.submit(shownModal(button), { title: 'Titre' }));
		expect(sent.content).toContain("n'est plus disponible");
		expect(sent.content).not.toMatch(/envoyé|15 minutes|expiré/);
		expect(h.created()).toEqual([]);
	});
});

describe('Notion refuse', () => {
	it('rend la saisie et dit que la tâche est refusée', async () => {
		const h = await createCreateHarness();
		h.store.fail('create', new DataError('requête refusée par Notion', 'validation_error'));
		const fake = await h.slash({ titre: 'Titre', echeance: '15/01' }, PLAIN_CHANNEL);
		const sent = last(fake);

		expect(fake.sent).toEqual([expect.objectContaining({ private: true })]);
		expect(sent.content).toContain('Notion a refusé la tâche');
		expect(h.entries.at(-1)).toMatchObject({ action: 'task.create', result: 'failure' });
		expect(h.output()).toContain('validation_error');
		const retry = await h.click(idOf(sent, RETRY));
		expect(prefilled(shownModal(retry))).toMatchObject({ title: 'Titre', due: '15/01' });
		expect(h.store.count('create')).toBe(1);
	});

	it('dit que la tâche existe, sans proposer de réessayer, quand seule la relecture échoue', async () => {
		const h = await createCreateHarness();
		h.store.fail('create', new DataError('tâche créée mais illisible', 'created_unreadable'));
		const sent = last(await h.slash({ titre: 'Titre' }));

		expect(sent.content).toContain('La tâche est créée');
		expect(sent.content).toContain('ne la recrée pas');
		expect(sent.components).toEqual([]);
		expect(h.store.count('create')).toBe(1);
	});
});
