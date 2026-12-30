import { describe, expect, it } from 'vitest';
import { destinationsOf, dueForReminder } from '../../../../src/modules/tasks/domain/reminders.js';
import { DEFAULT_SETTINGS } from '../../../../src/modules/tasks/domain/settings.js';
import {
	parseDaysBefore,
	parseWeekdays
} from '../../../../src/modules/tasks/domain/settingsInput.js';
import type { Status, Task } from '../../../../src/modules/tasks/domain/task.js';
import { task } from '../../../support/memoryStore.js';

/** Un lundi. */
const MONDAY = '2026-12-28';
const TUESDAY = '2026-12-29';

const mine = (id: string, day: string | undefined, fields: Partial<Task> = {}) =>
	task(id, { assigneeIds: ['moi'], ...(day && { due: { start: day } }), ...fields });

const due = (tasks: Task[], today = TUESDAY, settings = DEFAULT_SETTINGS) =>
	dueForReminder(tasks, 'moi', settings, today).map(({ id }) => id);

describe('dueForReminder', () => {
	it('rappelle la veille et le jour même', () => {
		const tasks = [mine('jour', TUESDAY), mine('veille', '2026-12-30'), mine('loin', '2026-12-31')];

		expect(due(tasks)).toEqual(['jour', 'veille']);
	});

	it("suit les jours choisis avant l'échéance", () => {
		const tasks = [mine('jour', TUESDAY), mine('semaine', '2027-01-05')];

		expect(due(tasks, TUESDAY, { ...DEFAULT_SETTINGS, daysBefore: [7] })).toEqual(['semaine']);
	});

	it('relance les retards le lundi seulement', () => {
		const tasks = [mine('retard', '2026-12-01')];

		expect(due(tasks, MONDAY)).toEqual(['retard']);
		expect(due(tasks, TUESDAY)).toEqual([]);
	});

	it("ne montre qu'une fois, un lundi, une tâche due le jour même", () => {
		expect(due([mine('jour', MONDAY)], MONDAY)).toEqual(['jour']);
	});

	it("prend la fin d'une période, au jour de Paris", () => {
		const tasks = [
			task('periode', {
				assigneeIds: ['moi'],
				due: { start: '2026-12-01', end: '2026-12-29T23:30:00Z' }
			})
		];

		// 23 h 30 UTC, c'est déjà le 30 à Paris : la veille est le 29.
		expect(due(tasks)).toEqual(['periode']);
		expect(due(tasks, MONDAY)).toEqual([]);
	});

	it.each<Status>(['En pause', 'Bloquée', 'En attente', 'En cours', 'En validation'])(
		'continue en « %s »',
		(status) => {
			expect(due([mine('t', TUESDAY, { status })])).toEqual(['t']);
		}
	);

	it.each<Status>(['Terminée', 'Annulée', 'Archivée'])("s'arrête en « %s »", (status) => {
		expect(due([mine('t', TUESDAY, { status })])).toEqual([]);
	});

	it("ignore les tâches sans échéance ou d'une autre personne", () => {
		const other = mine('autre', TUESDAY, { assigneeIds: ['eux'] });

		expect(due([mine('sans', undefined), other], MONDAY)).toEqual([]);
	});

	it("met les retards d'abord", () => {
		const tasks = [mine('jour', MONDAY), mine('retard', '2026-12-01')];

		expect(due(tasks, MONDAY)).toEqual(['retard', 'jour']);
	});
});

describe('destinationsOf', () => {
	const tasks = [
		task('a', { poleIds: ['un', 'deux'] }),
		task('b', { poleIds: ['sans-tableau'] }),
		task('c')
	];
	const channels = new Map([
		['un', '9001'],
		['deux', '9002']
	]);
	const split = (destination: 'dm' | 'channel' | 'both') =>
		[...destinationsOf(tasks, destination, (id) => channels.get(id))].map(([key, list]) => [
			key,
			list.map(({ id }) => id)
		]);

	it('garde tout en message privé', () => {
		expect(split('dm')).toEqual([['dm', ['a', 'b', 'c']]]);
	});

	it('choisit le salon du premier pôle, et le message privé sans tableau', () => {
		expect(split('channel')).toEqual([
			['channel:9001', ['a']],
			['dm', ['b', 'c']]
		]);
	});

	it('envoie aux deux endroits', () => {
		expect(split('both')).toEqual([
			['dm', ['a', 'b', 'c']],
			['channel:9001', ['a']]
		]);
	});

	it('ne prend pas le salon du second pôle', () => {
		const second = [task('d', { poleIds: ['sans-tableau', 'deux'] })];

		expect([...destinationsOf(second, 'channel', (id) => channels.get(id)).keys()]).toEqual(['dm']);
	});

	it("n'a aucune destination sans tâche", () => {
		expect(destinationsOf([], 'both', () => '9001').size).toBe(0);
	});
});

describe('les saisies des réglages', () => {
	it.each([
		['1,0', [1, 0]],
		['0, 7 ; 1', [7, 1, 0]],
		['1 1', [1]],
		['jamais', []],
		['Jamais', []]
	])('comprend les jours « %s »', (input, days) => {
		expect(parseDaysBefore(input)).toEqual(days);
	});

	it.each(['', '-1', '61', 'demain', '1,x', '1.5'])('refuse les jours « %s »', (input) => {
		expect(parseDaysBefore(input)).toBeUndefined();
	});

	it.each([
		['lundi', [1]],
		['Jeudi, lundi, jeudi', [1, 4]],
		['dimanche', [7]],
		['jamais', []]
	])('comprend les jours de semaine « %s »', (input, days) => {
		expect(parseWeekdays(input)).toEqual(days);
	});

	it.each(['', '1', 'lundis', 'lundi, jamais'])('refuse les jours de semaine « %s »', (input) => {
		expect(parseWeekdays(input)).toBeUndefined();
	});
});
