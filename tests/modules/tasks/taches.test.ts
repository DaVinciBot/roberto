/* `/taches`, les boutons des tableaux et les pages de la liste. */

import { describe, expect, it } from 'vitest';
import { TransientError } from '../../../src/core/errors.js';
import { OTHER_POLE, POLE } from '../../support/boards.js';
import { createConsultHarness, ME } from '../../support/consultHarness.js';
import { ACTOR, idOf, last, OTHER, STRANGER, type Sent } from '../../support/createHarness.js';
import { task } from '../../support/memoryStore.js';

const mine = { assigneeIds: [ME.notionId] };
const TASKS = [
	task('a', { ...mine, title: 'Alpha', due: { start: '2026-12-30' }, poleIds: [POLE.id] }),
	task('b', { ...mine, title: 'Bravo', due: { start: '2026-12-01' }, poleIds: [OTHER_POLE.id] }),
	task('c', { ...mine, title: 'Charlie', status: 'Terminée' }),
	task('d', { assigneeIds: ['notion-ada'], title: 'Delta', poleIds: [POLE.id] }),
	task('e', { title: 'Echo', poleIds: [POLE.id] })
];

const offered = (sent: Sent): string[] =>
	sent.components
		.find(({ custom_id }) => custom_id === 'tasks:pick:')
		?.options?.map(({ value }) => value) ?? [];
const text = (sent: Sent): string => sent.embeds[0]?.description ?? '';
const NO_PING = { parse: [] };

describe('/taches', () => {
	it("montre mes tâches ouvertes, en privé, dans l'ordre du tableau", async () => {
		const h = await createConsultHarness({ tasks: TASKS });
		const fake = await h.list();

		expect(fake.sent).toEqual([expect.objectContaining({ private: true })]);
		const sent = last(fake);
		expect(offered(sent)).toEqual(['b', 'a']);
		expect(sent.embeds[0]?.title).toBe('Mes tâches : 2');
		expect(text(sent).indexOf('Bravo')).toBeLessThan(text(sent).indexOf('Alpha'));
		expect(text(sent)).not.toContain('Delta');
		expect(sent.allowedMentions).toEqual(NO_PING);
		expect(sent.components.map(({ custom_id }) => custom_id)).toEqual(['tasks:pick:']);
	});

	it('combine les filtres', async () => {
		const h = await createConsultHarness({ tasks: TASKS });

		expect(offered(last(await h.list({ enRetard: true, pole: POLE.id })))).toEqual([]);
		expect(offered(last(await h.list({ personne: OTHER })))).toEqual(['d']);
		expect(offered(last(await h.list({ personne: OTHER, pole: OTHER_POLE.id })))).toEqual([]);
		const done = last(await h.list({ statut: 'Terminée' }));
		expect(offered(done)).toEqual(['c']);
		expect(text(done)).toContain('archivées');
		const open = last(await h.list({ statut: 'Pas commencée' }));
		expect(offered(open)).toEqual(['b', 'a', 'd', 'e']);
		expect(text(open)).not.toContain('archivées');
		expect(text(last(await h.list({ statut: 'Archivée' })))).toContain('seulement dans Notion');
	});

	it('avec `pole`, `statut` ou `en-retard`, montre les tâches de tout le monde', async () => {
		const h = await createConsultHarness({ tasks: TASKS });

		const pole = last(await h.list({ pole: POLE.id }));
		expect(offered(pole)).toEqual(['a', 'd', 'e']);
		expect(pole.embeds[0]?.title).toBe('Tâches : 3');
		expect(text(pole)).toContain('non assignée');
		expect(text(pole)).not.toContain('Personne :');
		expect(offered(last(await h.list({ enRetard: true })))).toEqual(['b']);
		expect(offered(last(await h.list({ statut: 'Terminée' })))).toEqual(['c']);
		// `en-retard:False` ne filtre rien : ce sont mes tâches.
		expect(offered(last(await h.list({ enRetard: false })))).toEqual(['b', 'a']);
	});

	it("montre la liste de tous à qui n'a pas de compte associé", async () => {
		const h = await createConsultHarness({ tasks: TASKS, linked: false });
		const sent = last(await h.list({ pole: POLE.id }));
		expect(sent.content).toBe('');
		expect(offered(sent)).toEqual(['a', 'd', 'e']);
	});

	it('garde la liste de tous en changeant de page', async () => {
		const tasks = Array.from({ length: 30 }, (_, index) =>
			task(`t${String(index).padStart(2, '0')}`, { poleIds: [POLE.id] })
		);
		const h = await createConsultHarness({ tasks });
		const first = last(await h.list({ pole: POLE.id }));
		const second = last(await h.click(idOf(first, 'tasks:page:1:')));
		expect(second.embeds[0]?.title).toBe('Tâches : 30');
		expect(offered(second)).toHaveLength(5);
	});

	it("dit qu'il n'y a rien, sans menu", async () => {
		const h = await createConsultHarness();
		const sent = last(await h.list());

		expect(text(sent)).toContain('Aucune tâche.');
		expect(sent.components).toEqual([]);
	});

	it('invite à associer son compte, ou celui de la personne demandée', async () => {
		const h = await createConsultHarness({ tasks: TASKS, linked: false });

		const own = last(await h.list());
		expect(own.content).toContain('/compte associer');
		expect(own.embeds).toEqual([]);
		const other = last(await h.list({ personne: STRANGER }));
		expect(other.content).toContain(`<@${STRANGER}>`);
		expect(other.content).toContain('/compte associer');
		expect(offered(last(await h.list({ personne: OTHER })))).toEqual(['d']);
	});

	it('refuse un pôle inconnu', async () => {
		const h = await createConsultHarness({ tasks: TASKS });
		expect(last(await h.list({ pole: 'x:y' })).content).toContain('Je ne connais pas ce pôle');
	});

	it('échappe les titres', async () => {
		const h = await createConsultHarness({
			tasks: [task('a', { ...mine, title: '[lien](https://x.invalid) <@123>' })]
		});
		const sent = last(await h.list());
		expect(text(sent)).toContain('\\[lien\\]\\(https://x.invalid\\) \\<@123\\>');
	});

	it("donne l'heure des données quand Notion est en panne", async () => {
		const h = await createConsultHarness({ tasks: TASKS });
		h.store.fail('listChangedSince', new TransientError('panne'));
		await h.sync();

		const sent = last(await h.list());
		expect(sent.embeds[0]?.footer?.text).toContain('Notion ne répond pas : données du');
	});

	it('pagine au-delà de 25 tâches, filtres compris', async () => {
		const many = Array.from({ length: 60 }, (_, index) =>
			task(`t${String(index).padStart(2, '0')}`, {
				...mine,
				title: `Tâche ${String(index).padStart(2, '0')} ${'x'.repeat(190)}`,
				status: 'En validation',
				poleIds: [POLE.id]
			})
		);
		const other = task('zz', { ...mine, title: 'Zulu', poleIds: [POLE.id] });
		const h = await createConsultHarness({ tasks: [...many, other] });

		const first = last(await h.list({ pole: POLE.id, statut: 'En validation' }));
		expect(offered(first)).toHaveLength(25);
		expect(offered(first)[0]).toBe('t00');
		expect(text(first).length).toBeLessThanOrEqual(4096);
		expect(first.embeds[0]?.footer?.text).toBe('Page 1 sur 3');
		const [previous, next] = first.components.filter(({ custom_id }) =>
			custom_id.startsWith('tasks:page:')
		);
		expect(previous?.disabled).toBe(true);
		expect(next?.disabled).toBeFalsy();

		const second = await h.click(next?.custom_id ?? '');
		expect(second.update).toHaveBeenCalledOnce();
		expect(offered(last(second))[0]).toBe('t25');
		const third = last(await h.click(last(second).components.at(-1)?.custom_id ?? ''));
		expect(offered(third)).toHaveLength(10);
		expect(offered(third)).not.toContain('zz');
		expect(third.components.at(-1)?.disabled).toBe(true);
	});

	it('revient à la dernière page quand des tâches ont disparu', async () => {
		const h = await createConsultHarness({ tasks: TASKS });
		const sent = last(await h.click(`tasks:page:7:${ACTOR}:::0`));
		expect(offered(sent)).toEqual(['b', 'a']);
	});
});

describe('pôle disparu et saisie des pôles', () => {
	it('dit dans la liste que le pôle filtré a disparu', async () => {
		const h = await createConsultHarness({ tasks: TASKS });
		const sent = last(await h.click(`tasks:page:0:${ACTOR}:disparu::0`));
		expect(text(sent)).toContain("Ce pôle n'existe plus.");
	});

	it('propose les pôles à la saisie', async () => {
		const h = await createConsultHarness();
		await expect(h.suggestPole('tres')).resolves.toEqual([{ name: POLE.name, value: POLE.id }]);
		await expect(h.suggestPole('')).resolves.toHaveLength(2);
	});
});

describe('boutons des tableaux', () => {
	it('« Mes tâches » montre les miennes en privé', async () => {
		const h = await createConsultHarness({ tasks: TASKS });
		const fake = await h.click('tasks:mine:');

		expect(fake.sent).toEqual([expect.objectContaining({ private: true })]);
		expect(offered(last(fake))).toEqual(['b', 'a']);
	});

	it('« Ouvrir une tâche » propose les tâches ouvertes du pôle', async () => {
		const h = await createConsultHarness({ tasks: TASKS, linked: false });
		const fake = await h.click(`tasks:open:${POLE.id}`);

		expect(fake.sent).toEqual([expect.objectContaining({ private: true })]);
		expect(offered(last(fake))).toEqual(['a', 'd', 'e']);
	});

	it('le menu ouvre la fiche, sans remplacer la liste', async () => {
		const h = await createConsultHarness({ tasks: TASKS });
		const picker = last(await h.click(`tasks:open:${POLE.id}`));
		const fake = await h.choose(idOf(picker, 'tasks:pick:'), 'd');

		expect(fake.sent).toEqual([expect.objectContaining({ private: true })]);
		expect(last(fake).embeds[0]?.title).toBe('Delta');
		expect(fake.update).not.toHaveBeenCalled();
	});

	it("ne répond qu'au bureau", async () => {
		const h = await createConsultHarness({ tasks: TASKS });
		const { fakeInteraction } = await import('../../support/discord.js');
		for (const customId of ['tasks:mine:', `tasks:open:${POLE.id}`, 'tasks:card:a']) {
			const fake = fakeInteraction({ kind: 'button', customId, roleIds: [] });
			await h.route(fake.interaction);
			expect(fake.sent[0]?.content).not.toContain('Alpha');
			expect(fake.reply.mock.calls[0]?.[0]).not.toHaveProperty('embeds');
		}
	});
});

describe("tableau d'un pôle disparu", () => {
	it('le dit', async () => {
		const h = await createConsultHarness();
		expect(last(await h.click('tasks:open:disparu')).content).toBe("Ce pôle n'existe plus.");
	});
});
