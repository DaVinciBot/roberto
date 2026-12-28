import { describe, expect, it } from 'vitest';
import { compareTasks, isOverdue } from '../../../../src/modules/tasks/domain/sorting.js';
import type { Task } from '../../../../src/modules/tasks/domain/task.js';

const today = '2026-12-23';

function task(title: string, fields: Partial<Task> = {}): Task {
	return {
		id: title,
		url: `https://example.test/${title}`,
		title,
		status: 'En cours',
		assigneeIds: [],
		poleIds: [],
		subtaskIds: [],
		blockedByIds: [],
		...fields
	};
}

describe('isOverdue', () => {
	it("n'est pas en retard le jour même, ni pendant une période", () => {
		expect(isOverdue(task('a', { due: { start: today } }), today)).toBe(false);
		expect(isOverdue(task('b', { due: { start: '2026-12-20', end: today } }), today)).toBe(false);
	});

	it('est en retard après la fin, sinon après le début', () => {
		expect(isOverdue(task('a', { due: { start: '2026-12-22' } }), today)).toBe(true);
		expect(isOverdue(task('b', { due: { start: '2026-12-20', end: '2026-12-22' } }), today)).toBe(
			true
		);
	});

	it("compte le jour de Paris d'une échéance avec heure", () => {
		const due = { start: '2026-12-22T23:30:00.000Z' };
		expect(isOverdue(task('a', { due }), today)).toBe(false);
	});

	it("n'est jamais en retard sans échéance ni une fois finie", () => {
		expect(isOverdue(task('a'), today)).toBe(false);
		const due = { start: '2026-12-01' };
		expect(isOverdue(task('b', { due, status: 'Terminée' }), today)).toBe(false);
	});
});

describe('compareTasks', () => {
	const sorted = [
		task('retard ancien', { due: { start: '2026-12-01' } }),
		task('retard récent', { due: { start: '2026-12-22' }, priority: 'Urgente' }),
		// Finie : jamais en retard, son échéance la place seulement avant celles du jour.
		task('finie', { due: { start: '2026-12-01' }, status: 'Terminée' }),
		task('urgente', { due: { start: today }, priority: 'Urgente' }),
		task('haute', { due: { start: today }, priority: 'Haute' }),
		task('moyenne', { due: { start: today }, priority: 'Moyenne' }),
		task('basse', { due: { start: today }, priority: 'Basse' }),
		task('écrire', { due: { start: today } }),
		task('zéro', { due: { start: today } }),
		task('plus tard', { due: { start: '2026-12-24' }, priority: 'Urgente' }),
		task('sans date urgente', { priority: 'Urgente' }),
		task('sans date')
	];

	it('trie retard, échéance, priorité, titre, puis tâches sans date', () => {
		expect([...sorted].reverse().sort(compareTasks(today))).toEqual(sorted);
	});

	it('départage deux titres identiques par identifiant', () => {
		const first = task('même', { id: '1' });
		const second = task('même', { id: '2' });
		expect(compareTasks(today)(first, second)).toBeLessThan(0);
		expect(compareTasks(today)(second, first)).toBeGreaterThan(0);
		expect(compareTasks(today)(first, first)).toBe(0);
	});
});
