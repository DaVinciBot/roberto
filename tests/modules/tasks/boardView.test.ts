import { describe, expect, it } from 'vitest';
import type { Task } from '../../../src/modules/tasks/domain/task.js';
import { renderBoard } from '../../../src/modules/tasks/views/board.js';
import { OTHER_POLE, POLE, publicT } from '../../support/boards.js';
import { task } from '../../support/memoryStore.js';

const LINKED = '123456789012345678';
const context = {
	today: '2026-12-28',
	accounts: { discordIdOf: (id: string) => (id === 'notion-ada' ? LINKED : undefined) },
	members: [
		{ id: 'notion-ada', name: 'Ada' },
		{ id: 'notion-bob', name: '**Bob**' }
	]
};

const inPole = (id: string, fields: Partial<Task> = {}) =>
	task(id, { poleIds: [POLE.id], ...fields });

function render(tasks: readonly Task[], extra: { stale?: Date } = {}, pole = POLE) {
	const board = renderBoard(pole, tasks, { ...context, ...extra }, publicT);
	const embed = board.embeds[0]?.toJSON() ?? {};
	return { board, embed, lines: (embed.description ?? '').split('\n') };
}

describe('tableau', () => {
	it('échappe le Markdown et ne notifie jamais', () => {
		const { board, embed } = render([inPole('a', { title: '@everyone **urgent**' })]);

		expect(board.allowedMentions).toEqual({ parse: [] });
		expect(embed.description).toContain('\\*\\*urgent\\*\\*');
	});

	it('neutralise chaque lien masqué et chaque mention écrite dans un titre', () => {
		const title = '[a](https://x.invalid) [b](https://y.invalid) <@42>\nsuite';
		const { lines } = render([inPole('a', { title })]);

		expect(lines).toEqual([
			'⚪ \\[a\\]\\(https://x.invalid\\) \\[b\\]\\(https://y.invalid\\) \\<@42\\> suite · non assignée'
		]);
	});

	it('montre la priorité, les assignés, puis la date ou le statut', () => {
		const { embed, lines } = render([
			inPole('a', {
				title: 'Relancer',
				priority: 'Haute',
				assigneeIds: ['notion-ada'],
				due: { start: '2027-01-08' }
			}),
			inPole('b', {
				title: 'Préparer',
				priority: 'Moyenne',
				assigneeIds: ['notion-bob'],
				status: 'En cours'
			}),
			inPole('c', { title: 'Trier' }),
			inPole('d', {
				title: 'Payer',
				priority: 'Urgente',
				assigneeIds: ['parti'],
				due: { start: '2026-12-18' }
			}),
			inPole('e', {
				title: 'Ranger',
				priority: 'Basse',
				due: { start: '2027-01-09', end: '2027-01-11' }
			})
		]);

		expect(embed.title).toBe('💰 Trésorerie : 5 tâches ouvertes');
		expect(lines).toEqual([
			'🟣 Payer · (nom inconnu) · **en retard** (ven. 18 déc.)',
			`🔴 Relancer · <@${LINKED}> · ven. 8 janv.`,
			'🟢 Ranger · non assignée · lun. 11 janv.',
			'🟡 Préparer · \\*\\*Bob\\*\\* · En cours',
			'⚪ Trier · non assignée'
		]);
	});

	it('propose les trois boutons du pôle', () => {
		const buttons = render([]).board.components[0]?.toJSON().components;

		expect(buttons).toEqual([
			expect.objectContaining({ custom_id: `tasks:new:${POLE.id}`, label: 'Nouvelle tâche' }),
			expect.objectContaining({ custom_id: `tasks:open:${POLE.id}`, label: 'Ouvrir une tâche' }),
			expect.objectContaining({ custom_id: 'tasks:mine:', label: 'Mes tâches' })
		]);
	});

	it('affiche 20 tâches puis « et 5 autres », dans les limites de Discord', () => {
		const tasks = Array.from({ length: 25 }, (_, index) =>
			inPole(`t${String(index).padStart(2, '0')}`, {
				title: `${String(index).padStart(2, '0')} ${'*_~|`'.repeat(40)}`,
				assigneeIds: ['notion-ada', 'notion-bob', 'x', 'y', 'z'],
				due: { start: '2026-09-30' },
				priority: 'Urgente'
			})
		);

		const { embed, lines } = render(tasks, { stale: new Date('2026-12-28T11:00:00Z') });

		expect(embed.title).toBe('💰 Trésorerie : 25 tâches ouvertes');
		expect(lines).toHaveLength(21);
		expect(lines.at(-1)).toBe('et 5 autres');
		expect(embed.description?.length).toBeLessThanOrEqual(4096);
		for (const line of lines.slice(0, 20)) {
			expect(line).toContain('…');
			expect(line).toContain(`<@${LINKED}>`);
			expect(line).toMatch(/\+\d · \*\*en retard\*\* \(mer\. 30 sept\.\)$/);
		}
	});

	it('ne coupe ni un émoji ni un échappement', () => {
		const { lines } = render([inPole('a', { title: '👩‍👩‍👧'.repeat(60) })]);

		expect(lines[0]).toMatch(/^⚪ (👩‍👩‍👧)+… · non assignée$/u);
	});

	it('nomme une tâche sans titre', () => {
		expect(render([inPole('a', { title: '  ' })]).lines).toEqual([
			'⚪ (sans titre) · non assignée'
		]);
	});

	it('affiche un tableau vide', () => {
		const { embed } = render([]);

		expect(embed.title).toBe('💰 Trésorerie');
		expect(embed.description).toBe('Aucune tâche ouverte.');
		expect(embed.footer).toBeUndefined();
	});

	it("dit l'heure des données quand Notion ne répond pas", () => {
		const { embed } = render([], { stale: new Date('2026-12-28T11:05:00Z') });

		expect(embed.footer?.text).toMatch(/^Notion ne répond pas : données du 28 déc\..*12:05\.$/);
	});

	it('montre une tâche de deux pôles sur les deux tableaux', () => {
		const shared = task('a', { title: 'Commune', poleIds: [POLE.id, OTHER_POLE.id] });

		expect(render([shared]).embed.description).toContain('Commune');
		expect(render([shared], {}, OTHER_POLE).embed.description).toContain('Commune');
		expect(render([task('b')]).embed.description).toBe('Aucune tâche ouverte.');
	});

	it('exclut Terminée, Annulée et Archivée', () => {
		const closed = (['Terminée', 'Annulée', 'Archivée'] as const).map((status) =>
			inPole(status, { status })
		);

		const { embed } = render([...closed, inPole('ouverte', { title: 'Ouverte' })]);

		expect(embed.title).toBe('💰 Trésorerie : 1 tâche ouverte');
		expect(embed.description).toBe('⚪ Ouverte · non assignée');
	});
});
