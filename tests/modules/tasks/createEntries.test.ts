/* Les autres entrées de la création : le bouton d'un tableau et le menu d'un message. */

import { describe, expect, it } from 'vitest';
import { DataError, TransientError } from '../../../src/core/errors.js';
import { OTHER_POLE, POLE } from '../../support/boards.js';
import {
	createCreateHarness,
	idOf,
	last,
	NAMED_CHANNEL,
	OTHER,
	PLAIN_CHANNEL,
	prefilled,
	shownModal
} from '../../support/createHarness.js';
import { fakeInteraction } from '../../support/discord.js';

const RETRY = 'tasks:retry:';

describe('bouton « Nouvelle tâche » du tableau', () => {
	it('ouvre le formulaire avant tout, avec le pôle du tableau', async () => {
		const h = await createCreateHarness();
		const button = await h.click(`tasks:new:${OTHER_POLE.id}`);

		expect(button.deferReply).not.toHaveBeenCalled();
		await h.submit(shownModal(button), { title: 'Depuis le tableau' });
		expect(h.created()).toEqual([
			{ title: 'Depuis le tableau', assigneeIds: [], poleIds: [OTHER_POLE.id] }
		]);
	});

	it("ignore un pôle qui n'existe plus", async () => {
		const h = await createCreateHarness();
		const button = await h.click('tasks:new:pole-disparu');

		await h.submit(shownModal(button), { title: 'Titre' });
		expect(h.created()).toEqual([{ title: 'Titre', assigneeIds: [], poleIds: [] }]);
	});
});

describe('« Créer une tâche » sur un message', () => {
	it('préremplit avec la première ligne du message, 200 caractères au plus', async () => {
		const h = await createCreateHarness();
		const line = `${'a'.repeat(199)}😀 suite`;
		const fake = await h.onMessage({ content: `\n   \n  ${line}\nseconde ligne` });

		expect(fake.deferReply).not.toHaveBeenCalled();
		expect(prefilled(shownModal(fake))).toMatchObject({
			title: 'a'.repeat(199),
			description: '',
			due: ''
		});
	});

	it('remplace les mentions par des noms, ou garde le texte brut hors du cache', async () => {
		const h = await createCreateHarness();
		const content = `Voir <#${NAMED_CHANNEL}>`;
		const unknown = await h.onMessage({ content: 'Fil archivé', channelId: '7777' });
		const known = await h.onMessage({ content });

		expect(prefilled(shownModal(unknown))).toMatchObject({ title: 'Fil archivé' });
		expect(prefilled(shownModal(known))).toMatchObject({ title: 'Voir #annonces' });
	});

	it('ouvre un titre vide pour un message sans texte', async () => {
		const h = await createCreateHarness();
		const fake = await h.onMessage({ content: '' });

		expect(prefilled(shownModal(fake))).toMatchObject({ title: '' });
	});

	it('ajoute le lien du message, sans copier le reste', async () => {
		const h = await createCreateHarness();
		const fake = await h.onMessage({ content: 'Titre\nle reste' });

		await h.submit(shownModal(fake));
		expect(h.created()).toEqual([
			{
				title: 'Titre',
				sourceUrl: `https://discord.com/channels/1000/${PLAIN_CHANNEL}/123456789012345678`,
				assigneeIds: [],
				poleIds: []
			}
		]);
	});

	it('reçoit le pôle du tableau du salon', async () => {
		const h = await createCreateHarness();
		const fake = await h.onMessage({ content: 'Titre', channelId: '9000' });

		await h.submit(shownModal(fake));
		expect(h.created()).toEqual([expect.objectContaining({ poleIds: [POLE.id] })]);
	});

	it("n'écrit ni le titre, ni le message, ni un nom dans les journaux", async () => {
		const h = await createCreateHarness();
		// Des noms reconnaissables, repris à la lecture complète du lendemain.
		h.store.directory.members[0] = { id: 'notion-ada', name: 'MEMBRE-SECRET' };
		h.store.directory.poles[0] = { id: POLE.id, name: 'POLE-SECRET' };
		h.clock.now = new Date('2026-12-24T12:00:00Z');
		await h.job('sync');
		const fake = await h.onMessage({ content: 'TITRE-SECRET\nMESSAGE-SECRET' });
		h.store.fail('create', new TransientError('TITRE-SECRET MESSAGE-SECRET'));
		const failed = await h.submit(shownModal(fake), { description: 'DESCRIPTION-SECRETE' });
		const retry = await h.click(idOf(last(failed), RETRY));
		h.store.fail('create', new Error('TITRE-SECRET DESCRIPTION-SECRETE'));
		await h.submit(shownModal(retry));
		h.store.fail('create', new DataError('TITRE-SECRET MEMBRE-SECRET', 'validation_error'));
		await h.slash({ titre: 'TITRE-SECRET', assigne: OTHER });
		const done = await h.slash({ titre: 'TITRE-SECRET', assigne: OTHER, pole: POLE.id });
		expect(last(done).content).toContain('POLE-SECRET');

		const traces = `${h.output()}${JSON.stringify([h.entries, h.alert.mock.calls])}`;
		expect(h.output()).toContain('interaction en échec');
		expect(traces).not.toMatch(/SECRET/);
	});

	it("refuse qui n'a pas le rôle du bureau, sans formulaire", async () => {
		const h = await createCreateHarness();
		const fake = fakeInteraction({ kind: 'button', customId: 'tasks:new:x', roleIds: [] });
		await h.route(fake.interaction);

		expect(fake.showModal).not.toHaveBeenCalled();
	});
});
