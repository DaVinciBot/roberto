/* La fiche d'une tâche. */

import { describe, expect, it, vi } from 'vitest';
import { TransientError } from '../../../src/core/errors.js';
import { STATUSES } from '../../../src/modules/tasks/domain/task.js';
import { OTHER_POLE, POLE } from '../../support/boards.js';
import { createConsultHarness, ME, NOTION_URL } from '../../support/consultHarness.js';
import { idOf, last, OTHER, type Sent } from '../../support/createHarness.js';
import { task } from '../../support/memoryStore.js';

const full = task('a', {
	url: `${NOTION_URL}a`,
	title: 'Relancer <le> partenaire',
	status: 'En cours',
	priority: 'Haute',
	due: { start: '2026-12-01T14:00:00.000+01:00', end: '2026-12-10' },
	assigneeIds: ['notion-ada', ME.notionId, 'notion-zoe'],
	poleIds: [POLE.id, OTHER_POLE.id],
	parentId: 'p',
	subtaskIds: ['s', 'inconnue'],
	blockedByIds: ['b1', 'b2']
});
const TASKS = [full, task('s', { title: 'Rédiger' }), task('p', { title: 'Projet mère' })];

const fields = (sent: Sent): Record<string, string> =>
	Object.fromEntries((sent.embeds[0]?.fields ?? []).map(({ name, value }) => [name, value]));
const link = (sent: Sent) => sent.components.find(({ url }) => url !== undefined);

async function open(tasks = TASKS, description = '') {
	const h = await createConsultHarness({ tasks });
	vi.spyOn(h.store, 'getDescription').mockResolvedValue(description);
	const fake = await h.click('tasks:card:a');
	return { h, fake, sent: last(fake) };
}

describe("fiche d'une tâche", () => {
	it('montre champs, description, sous-tâches, blocages et lien, en privé', async () => {
		const { fake, sent } = await open(TASKS, '# Titre\n@everyone <@123> [x](https://x.invalid)');

		expect(fake.sent).toEqual([expect.objectContaining({ private: true })]);
		expect(fake.deferReply).toHaveBeenCalledBefore(fake.followUp);
		expect(sent.allowedMentions).toEqual({ parse: [] });
		expect(sent.embeds[0]?.title).toBe('Relancer \\<le\\> partenaire');
		expect(sent.embeds[0]?.description).toBe(
			'\\# Titre\n@everyone \\<@123\\> \\[x\\]\\(https://x.invalid\\)'
		);
		expect(fields(sent)).toEqual({
			Statut: 'En cours',
			Priorité: '🔴 Haute',
			Échéance: 'du mardi 1 décembre 2026 à 14:00 au jeudi 10 décembre 2026 (en retard)',
			Assignés: `<@${OTHER}>, <@4000>, (nom inconnu)`,
			Pôle: `${POLE.name}, ${OTHER_POLE.name}`,
			'Tâche parente': '• Projet mère',
			'Sous-tâches': '• Rédiger\net 1 autre',
			'Bloquée par': '2 tâches'
		});
		expect(link(sent)).toMatchObject({ url: `${NOTION_URL}a`, label: 'Ouvrir dans Notion' });
	});

	it('propose les dix statuts, et des boutons pour les plus utiles', async () => {
		const { sent } = await open();
		const menu = sent.components.find(({ custom_id }) => custom_id === 'tasks:status:a');

		expect(menu?.options?.map(({ value }) => value)).toEqual([...STATUSES]);
		expect(menu?.options?.filter((option) => option.default).map(({ value }) => value)).toEqual([
			'En cours'
		]);
		expect(
			sent.components
				.filter(({ options, url }) => options === undefined && url === undefined)
				.map(({ custom_id, disabled }) => [custom_id, disabled ?? false])
		).toEqual([
			['tasks:status:a:En cours', true],
			['tasks:status:a:En attente', false],
			['tasks:status:a:Terminée', false],
			['tasks:modify:a', false],
			['tasks:status:a:Annulée', false]
		]);
	});

	it.each([
		['https://notion.com/a', true],
		['https://espace.notion.so/a', true],
		['http://www.notion.so/a', false],
		['https://notion.so.exemple.invalid/a', false],
		['https://fauxnotion.so/a', false],
		['pas une adresse', false]
	])('lien vers %s : %s', async (url, shown) => {
		const { sent } = await open([task('a', { url })]);
		expect(link(sent) !== undefined).toBe(shown);
	});

	it('reste dans les limites de Discord au pire', async () => {
		const ids = Array.from({ length: 60 }, (_, index) => `s${String(index)}`);
		const worst = task('a', {
			title: '*'.repeat(2000),
			assigneeIds: ids,
			subtaskIds: ids,
			blockedByIds: ids
		});
		const subs = ids.map((id) => task(id, { title: '*'.repeat(200) }));
		const { sent } = await open([worst, ...subs], '*'.repeat(1000));

		expect(sent.embeds[0]?.description).toContain('suite dans Notion');
		expect(fields(sent)['Sous-tâches']).toMatch(/et \d+ autres$/);
	});

	it('dit que la description manque quand Notion ne la donne pas', async () => {
		const h = await createConsultHarness({ tasks: TASKS });
		h.store.fail('getDescription', new TransientError('panne'));
		h.store.fail('listChangedSince', new TransientError('panne'));
		await h.sync();
		const sent = last(await h.click('tasks:card:a'));

		expect(sent.embeds[0]?.description).toContain('Description indisponible');
		expect(sent.embeds[0]?.footer?.text).toContain('données du');
	});

	it("dit quand la tâche n'est pas dans la liste", async () => {
		const h = await createConsultHarness();
		for (const fake of [
			await h.click('tasks:card:ailleurs'),
			await h.click('tasks:modify:ailleurs'),
			await h.click('tasks:status:ailleurs:Terminée'),
			await h.choose('tasks:status:ailleurs', 'Terminée'),
			await h.choose('tasks:pick:', 'ailleurs'),
			await h.click('tasks:cancel:ailleurs:yes:En cours')
		]) {
			expect(fake.sent).toEqual([expect.objectContaining({ private: true })]);
			expect(last(fake).content).toContain("n'est plus dans ma liste");
		}
		expect(h.store.count('get')).toBe(0);
	});

	it('nomme « (sans titre) » une tâche liée sans titre', async () => {
		const { sent } = await open([
			task('a', { parentId: 'p', subtaskIds: ['s'] }),
			task('p', { title: '  ' }),
			task('s', { title: '' })
		]);
		expect(fields(sent)).toMatchObject({
			'Tâche parente': '• (sans titre)',
			'Sous-tâches': '• (sans titre)'
		});
	});

	it("n'affiche pas l'heure des données sur une tâche que Notion vient de donner", async () => {
		const h = await createConsultHarness({ tasks: TASKS });
		h.store.fail('listChangedSince', new TransientError('panne'));
		await h.sync();

		const written = last(await h.click('tasks:status:a:Terminée'));
		expect(written.embeds[0]?.footer).toBeUndefined();
		const cached = last(await h.click('tasks:card:s'));
		expect(cached.embeds[0]?.footer?.text).toContain('données du');
	});

	it("s'ouvre depuis la confirmation d'une création", async () => {
		const h = await createConsultHarness();
		const created = last(await h.create({ title: 'Neuve' }));
		const sent = last(await h.click(idOf(created, 'tasks:card:')));
		expect(sent.embeds[0]?.title).toBe('Neuve');
	});
});
