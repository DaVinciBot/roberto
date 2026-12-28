/* Changer le statut et modifier une tâche. */

import { describe, expect, it } from 'vitest';
import { TransientError } from '../../../src/core/errors.js';
import { STATUSES, type Task } from '../../../src/modules/tasks/domain/task.js';
import { OTHER_POLE, POLE } from '../../support/boards.js';
import { createConsultHarness, ME, NOTION_URL } from '../../support/consultHarness.js';
import {
	ACTOR,
	idOf,
	last,
	OTHER,
	prefilled,
	shownModal,
	STRANGER,
	type Sent
} from '../../support/createHarness.js';
import { task } from '../../support/memoryStore.js';
import type { Answers } from '../../support/modalSubmit.js';

const base: Partial<Task> = { url: `${NOTION_URL}a`, title: 'Relancer', poleIds: [POLE.id] };
const tasks = (fields: Partial<Task> = {}) => [task('a', { ...base, ...fields })];
const status = (sent: Sent): string | undefined =>
	sent.embeds[0]?.fields?.find(({ name }) => name === 'Statut')?.value;

async function edit(fields: Partial<Task> = {}) {
	const h = await createConsultHarness({ tasks: tasks(fields) });
	const modal = shownModal(await h.click('tasks:modify:a'));
	const send = (answers: Answers = {}) => h.submit(modal, answers);
	return { h, modal, send };
}

describe('statut', () => {
	it('change par un bouton et montre la fiche à jour', async () => {
		const h = await createConsultHarness({ tasks: tasks() });
		const fake = await h.click('tasks:status:a:En cours');

		expect(fake.deferUpdate).toHaveBeenCalledBefore(fake.editReply);
		expect(h.updates()).toEqual([{ status: 'En cours' }]);
		expect(status(last(fake))).toBe('En cours');
		expect(last(fake).content).toBe('');
		expect(h.entries.at(-1)).toMatchObject({ actorId: ACTOR, action: 'task.status' });
	});

	it.each(STATUSES.filter((one) => one !== 'Annulée' && one !== 'Pas commencée'))(
		'change par le menu : %s',
		async (chosen) => {
			const h = await createConsultHarness({ tasks: tasks() });
			const fake = await h.choose('tasks:status:a', chosen);

			expect(h.updates()).toEqual([{ status: chosen }]);
			expect(status(last(fake))).toBe(chosen);
		}
	);

	it('ne garde aucun bouton sur une tâche archivée', async () => {
		const h = await createConsultHarness({ tasks: tasks() });
		const sent = last(await h.choose('tasks:status:a', 'Archivée'));

		expect(sent.components.map(({ label }) => label)).toEqual(['Ouvrir dans Notion']);
		expect(sent.content).toContain('archivée');
	});

	it.each(['bouton', 'menu'])('demande confirmation pour « Annulée », par le %s', async (path) => {
		const h = await createConsultHarness({ tasks: tasks() });
		const asked =
			path === 'menu'
				? await h.choose('tasks:status:a', 'Annulée')
				: await h.click('tasks:status:a:Annulée');

		expect(h.updates()).toEqual([]);
		expect(asked.update).toHaveBeenCalledOnce();
		const sent = last(asked);
		expect(sent.content).toContain('Annuler « Relancer » ?');
		expect(sent.embeds).toEqual([]);
		expect(sent.components.map(({ custom_id }) => custom_id)).toEqual([
			'tasks:cancel:a:yes',
			'tasks:cancel:a:no'
		]);

		const kept = await h.click('tasks:cancel:a:no');
		expect(h.updates()).toEqual([]);
		expect(status(last(kept))).toBe('Pas commencée');
		const done = await h.click('tasks:cancel:a:yes');
		expect(h.updates()).toEqual([{ status: 'Annulée' }]);
		expect(status(last(done))).toBe('Annulée');
	});

	it("part de l'état actuel quand la fiche est ancienne", async () => {
		const h = await createConsultHarness({ tasks: tasks() });
		h.store.edit('a', { status: 'En cours', title: 'Renommée' });
		const sent = last(await h.click('tasks:status:a:En cours'));

		expect(h.updates()).toEqual([]);
		expect(sent.embeds[0]?.title).toBe('Renommée');
		expect(status(sent)).toBe('En cours');
	});

	it("dit qu'une tâche n'existe plus et la retire du tableau", async () => {
		const h = await createConsultHarness({ tasks: tasks() });
		h.store.trash('a');
		const board = () => [...(h.channels.get('9000')?.messages.values() ?? [])][0];
		expect(board()?.embed.description).toContain('Relancer');
		const fake = await h.click('tasks:status:a:Terminée');

		const sent = last(fake);
		expect(sent.content).toBe("Cette tâche n'existe plus.");
		expect(sent.components).toEqual([]);
		expect(last(await h.click('tasks:card:a')).content).toContain("n'est plus dans ma liste");
		expect(board()?.embed.description).not.toContain('Relancer');
	});

	it('dit que le changement est peut-être perdu quand Notion ne répond pas', async () => {
		const h = await createConsultHarness({ tasks: tasks() });
		h.store.fail('update', new TransientError('panne'));
		const fake = await h.click('tasks:status:a:Terminée');

		expect(fake.editReply).not.toHaveBeenCalled();
		expect(last(fake).content).toContain('peut-être pas enregistré');
		expect(last(fake).components.map(({ custom_id }) => custom_id)).toEqual(['tasks:card:a']);
		expect(fake.sent).toEqual([expect.objectContaining({ private: true })]);
	});

	it('refuse un statut inventé', async () => {
		const h = await createConsultHarness({ tasks: tasks() });
		await h.click('tasks:status:a:Inventé');
		expect(h.updates()).toEqual([]);
	});
});

describe('modifier', () => {
	const rich: Partial<Task> = {
		assigneeIds: ['notion-zoe', ME.notionId],
		due: { start: '2026-12-30T14:00:00.000+01:00', end: '2027-03-01' },
		priority: 'Basse'
	};

	it('ouvre le formulaire prérempli en première réponse', async () => {
		const { h, modal } = await edit(rich);

		expect(prefilled(modal)).toMatchObject({
			title: 'Relancer',
			assignees: [ACTOR],
			due: '30/12/2026',
			priority: ['Basse'],
			pole: [POLE.id]
		});
		expect(h.store.count('get')).toBe(0);
	});

	it("n'envoie que les champs changés ; garde l'heure et la fin de l'échéance", async () => {
		const { h, send } = await edit(rich);
		const fake = await send({ due: '15/01/2027' });

		expect(h.updates()).toEqual([
			{ due: { start: '2027-01-15T14:00:00.000+01:00', end: '2027-03-01' } }
		]);
		expect(fake.sent).toEqual([expect.objectContaining({ private: true })]);
		expect(last(fake).content).toBe('Tâche modifiée.');
		expect(last(fake).embeds[0]?.title).toBe('Relancer');
	});

	it("n'écrit rien quand rien ne change", async () => {
		const { h, send } = await edit(rich);
		const fake = await send();

		expect(h.updates()).toEqual([]);
		expect(last(fake).content).toBe("Rien n'a changé : je n'ai rien écrit.");
	});

	it('garde un assigné Notion non associé quand on modifie les autres', async () => {
		const { h, send } = await edit(rich);
		await send({ assignees: [OTHER] });

		expect(h.updates()).toEqual([{ assigneeIds: ['notion-zoe', 'notion-ada'] }]);
	});

	it("applique les ajouts et les retraits à la tâche d'aujourd'hui", async () => {
		const { h, send } = await edit(rich);
		h.store.edit('a', {
			assigneeIds: ['notion-zoe', ME.notionId, 'notion-tard'],
			poleIds: [POLE.id, 'pole-tard'],
			title: 'Renommée ailleurs'
		});
		await send({ assignees: [ACTOR, OTHER], pole: [OTHER_POLE.id] });

		expect(h.updates()).toEqual([
			{
				assigneeIds: ['notion-zoe', ME.notionId, 'notion-tard', 'notion-ada'],
				poleIds: ['pole-tard', OTHER_POLE.id]
			}
		]);
	});

	it("garde l'ajout d'autrui quand on retire quelqu'un", async () => {
		const { h, send } = await edit(rich);
		h.store.edit('a', { assigneeIds: ['notion-zoe', ME.notionId, 'notion-ada'] });
		await send({ assignees: [] });

		expect(h.updates()).toEqual([{ assigneeIds: ['notion-zoe', 'notion-ada'] }]);
	});

	it.each([
		['une date incomprise', { due: 'bientôt' }, "Je ne comprends pas l'échéance"],
		['un titre vide', { title: ' ' }, 'Il manque le titre'],
		['un assigné non associé', { assignees: [STRANGER] }, `<@${STRANGER}>`]
	])('garde la saisie derrière « Réessayer » : %s', async (_, answers, expected) => {
		const { h, send } = await edit(rich);
		const refused = last(await send({ priority: ['Urgente'], ...answers }));

		expect(h.updates()).toEqual([]);
		expect(refused.content).toContain(expected);
		expect(refused.content).toContain("Rien n'est changé.");
		const reopened = shownModal(await h.click(idOf(refused, 'tasks:retry:')));
		expect(reopened.toJSON().custom_id).toMatch(/^tasks:edit:/);
		expect(prefilled(reopened)).toMatchObject({ priority: ['Urgente'] });

		await h.submit(reopened, { title: 'Relancer', due: '', assignees: [ACTOR] });
		expect(h.updates()).toEqual([{ priority: 'Urgente', due: null }]);
	});

	it('garde la saisie quand Notion ne répond pas, sans rien affirmer', async () => {
		const { h, send } = await edit(rich);
		h.store.fail('update', new TransientError('panne'));
		const failed = last(await send({ title: 'Nouveau' }));

		expect(failed.content).toContain('peut-être pas enregistré');
		expect(failed.components.map(({ custom_id }) => custom_id.split(':')[1])).toEqual([
			'retry',
			'card'
		]);
		const reopened = shownModal(await h.click(idOf(failed, 'tasks:retry:')));
		expect(prefilled(reopened)).toMatchObject({ title: 'Nouveau' });
		await h.submit(reopened);
		expect(h.updates().at(-1)).toEqual({ title: 'Nouveau' });
		expect(h.output()).not.toContain('Nouveau');
		expect(JSON.stringify(h.entries)).not.toContain('Nouveau');
	});

	it("dit qu'une tâche n'existe plus", async () => {
		const { h, send } = await edit(rich);
		h.store.trash('a');
		const sent = last(await send({ title: 'Nouveau' }));

		expect(sent.content).toBe("Cette tâche n'existe plus.");
		expect(last(await h.click('tasks:card:a')).content).toContain("n'est plus dans ma liste");
	});

	it("dit qu'une saisie déjà envoyée n'est plus disponible", async () => {
		const { h, send } = await edit(rich);
		await send({ title: 'Une fois' });
		const again = last(await send({ title: 'Deux fois' }));

		expect(h.updates()).toEqual([{ title: 'Une fois' }]);
		expect(again.content).toContain("n'est plus disponible");
		expect(again.content).not.toMatch(/envoyée|15 minutes/);
	});
});
