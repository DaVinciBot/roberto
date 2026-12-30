import { describe, expect, it } from 'vitest';
import {
	addDays,
	dayOf,
	deadlineDay,
	dueDay,
	hourOf,
	moveDue,
	parseDueDate,
	weekdayOf
} from '../../../../src/modules/tasks/domain/dates.js';

// Un mercredi.
const today = '2026-12-23';

describe('jour et heure à Paris', () => {
	it('change de jour à minuit à Paris, été comme hiver', () => {
		expect(dayOf(new Date('2026-12-23T23:30:00Z'))).toBe('2026-12-24');
		expect(dayOf(new Date('2026-12-23T22:59:59Z'))).toBe('2026-12-23');
		expect(dayOf(new Date('2026-07-01T22:30:00Z'))).toBe('2026-07-02');
	});

	it("donne l'heure de Paris, de 0 à 23", () => {
		expect(hourOf(new Date('2026-12-23T08:00:00Z'))).toBe(9);
		expect(hourOf(new Date('2026-07-01T07:00:00Z'))).toBe(9);
		expect(hourOf(new Date('2026-12-23T23:00:00Z'))).toBe(0);
	});

	it('numérote les jours de lundi (1) à dimanche (7)', () => {
		expect(weekdayOf('2026-12-21')).toBe(1);
		expect(weekdayOf('2026-12-27')).toBe(7);
	});

	it("ajoute des jours à travers les mois, les années et le changement d'heure", () => {
		expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
		expect(addDays('2027-03-27', 2)).toBe('2027-03-29');
		expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
	});

	it.each([
		['2027-01-10', '2027-01-10'],
		['2027-01-10T23:30:00.000Z', '2027-01-11'],
		['2027-01-10T23:30:00.000-05:00', '2027-01-11'],
		['2027-01-11T00:30:00.000+09:00', '2027-01-10'],
		['2027-01-10T23:30:00', '2027-01-10']
	])('lit le jour de Paris de %s', (value, expected) => {
		expect(dueDay(value)).toBe(expected);
	});
});

describe('deadlineDay', () => {
	it('prend le jour de Paris de la fin, sinon du début', () => {
		expect(deadlineDay({ start: '2027-01-10' })).toBe('2027-01-10');
		expect(deadlineDay({ start: '2027-01-10', end: '2027-01-12T23:30:00.000Z' })).toBe(
			'2027-01-13'
		);
	});
});

describe('parseDueDate', () => {
	it.each([
		['demain', '2026-12-24'],
		["Aujourd'hui", '2026-12-23'],
		['aujourd\u2019hui', '2026-12-23'],
		['  DEMAIN ', '2026-12-24'],
		['démain', '2026-12-24'],
		['lundi', '2026-12-28'],
		['mardi', '2026-12-29'],
		['mercredi', '2026-12-30'],
		['jeudi', '2026-12-24'],
		['vendredi', '2026-12-25'],
		['samedi', '2026-12-26'],
		['Dimanche', '2026-12-27'],
		['23/12', '2026-12-23'],
		['22/12', '2027-12-22'],
		['5/1', '2027-01-05'],
		['15/01', '2027-01-15'],
		['15/01/2027', '2027-01-15'],
		['2027-01-15', '2027-01-15'],
		['29/02', '2028-02-29'],
		['29/02/2027', undefined],
		['31/02', undefined],
		['15/13', undefined],
		['0/01', undefined],
		['22/12/2026', undefined],
		['2026-12-22', undefined],
		['2027-13-01', undefined],
		["n'importe quoi", undefined],
		['', undefined]
	])('comprend %s', (input, expected) => {
		expect(parseDueDate(input, today)).toBe(expected);
	});
});

describe('moveDue', () => {
	it("pose une date quand il n'y en avait pas", () => {
		expect(moveDue(undefined, '2027-01-15')).toEqual({ start: '2027-01-15' });
	});

	it("garde l'heure et retire une fin dépassée", () => {
		expect(
			moveDue({ start: '2027-01-10T14:00:00.000+01:00', end: '2027-01-12' }, '2027-01-15')
		).toEqual({ start: '2027-01-15T14:00:00.000+01:00' });
		expect(moveDue({ start: '2027-01-10', end: '2027-01-12' }, '2027-01-15')).toEqual({
			start: '2027-01-15'
		});
	});

	it("garde telle quelle une fin qui n'est pas dépassée", () => {
		expect(moveDue({ start: '2027-01-10', end: '2027-01-15' }, '2027-01-15')).toEqual({
			start: '2027-01-15',
			end: '2027-01-15'
		});
		expect(
			moveDue({ start: '2027-01-10T14:00:00.000+01:00', end: '2027-01-15' }, '2027-01-15').end
		).toBe('2027-01-15');
	});

	it('compare les instants quand le début et la fin ont une heure', () => {
		const due = { start: '2027-01-10T14:00:00.000+01:00', end: '2027-01-15T12:00:00.000+01:00' };
		expect(moveDue(due, '2027-01-15').end).toBeUndefined();
		expect(moveDue(due, '2027-01-14').end).toBe(due.end);
	});

	it('garde une fin en `Z` plus tardive que le nouveau début', () => {
		const due = { start: '2027-01-10T14:00:00.000+01:00', end: '2027-01-15T13:30:00.000Z' };
		expect(moveDue(due, '2027-01-15')).toEqual({
			start: '2027-01-15T14:00:00.000+01:00',
			end: due.end
		});
	});

	it('lit une date-heure sans décalage comme une heure de Paris', () => {
		expect(moveDue({ start: '2027-01-10T14:00:00' }, '2027-07-15').start).toBe(
			'2027-07-15T14:00:00.000+02:00'
		);
		const due = { start: '2027-01-10T14:00:00', end: '2027-01-15T13:30:00' };
		expect(moveDue(due, '2027-01-15').end).toBeUndefined();
		expect(moveDue(due, '2027-01-14').end).toBe(due.end);
	});

	it('garde le jour demandé pour une heure sautée au printemps', () => {
		const { start } = moveDue({ start: '2027-01-10T02:30:00.000+01:00' }, '2027-03-28');
		expect(start).toBe('2027-03-28T02:30:00.000+01:00');
		expect(dueDay(start)).toBe('2027-03-28');
	});

	it("prend la seconde occurrence d'une heure répétée à l'automne", () => {
		const { start } = moveDue({ start: '2027-01-10T02:30:00.000+01:00' }, '2027-10-31');
		expect(start).toBe('2027-10-31T02:30:00.000+01:00');
	});

	it.each([
		['2027-01-10T14:00:00.000+01:00', '2027-07-15', '2027-07-15T14:00:00.000+02:00'],
		['2027-07-10T14:00:00.000+02:00', '2027-12-15', '2027-12-15T14:00:00.000+01:00'],
		['2027-01-10T13:00:00.000Z', '2027-07-15', '2027-07-15T14:00:00.000+02:00'],
		['2027-01-10T00:30:00.000+01:00', '2027-03-28', '2027-03-28T00:30:00.000+01:00'],
		['2027-01-10T03:30:00.000+01:00', '2027-03-28', '2027-03-28T03:30:00.000+02:00'],
		['2027-01-10T01:30:00.000+01:00', '2027-10-31', '2027-10-31T01:30:00.000+02:00'],
		['2027-01-10T03:30:00.000+01:00', '2027-10-31', '2027-10-31T03:30:00.000+01:00']
	])("réécrit l'heure de Paris de %s au %s", (start, day, expected) => {
		expect(moveDue({ start }, day).start).toBe(expected);
	});
});
