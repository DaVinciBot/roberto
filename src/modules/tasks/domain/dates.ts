import type { Day, Due } from './task.js';

const PARIS = new Intl.DateTimeFormat('en-US', {
	timeZone: 'Europe/Paris',
	hourCycle: 'h23',
	year: 'numeric',
	month: 'numeric',
	day: 'numeric',
	hour: 'numeric',
	minute: 'numeric',
	second: 'numeric'
});

const DAY_MS = 86_400_000;
const WEEKDAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
/** Une date-heure qui désigne un instant : elle porte `Z` ou un décalage. */
const INSTANT = /T.*(?:Z|[+-]\d{2}:\d{2})$/;
/** Une date-heure sans décalage : une heure murale de Paris. */
const LOCAL = /T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;

/** L'heure murale de Paris, portée par les champs UTC de la date rendue. */
function parisWall(date: Date): Date {
	const parts = new Map(PARIS.formatToParts(date).map(({ type, value }) => [type, Number(value)]));
	const part = (type: Intl.DateTimeFormatPartTypes): number => parts.get(type) ?? 0;
	return new Date(
		Date.UTC(
			part('year'),
			part('month') - 1,
			part('day'),
			part('hour'),
			part('minute'),
			part('second'),
			date.getUTCMilliseconds()
		)
	);
}

export function dayOf(date: Date): Day {
	return parisWall(date).toISOString().slice(0, 10);
}

export function hourOf(date: Date): number {
	return parisWall(date).getUTCHours();
}

/** Le jour à Paris d'une valeur Notion : jour seul ou date-heure. */
export function dueDay(value: string): Day {
	return INSTANT.test(value) ? dayOf(new Date(value)) : value.slice(0, 10);
}

/** Le jour qui fait l'échéance : la fin d'une période, sinon le début. */
export function deadlineDay(due: Due): Day {
	return dueDay(due.end ?? due.start);
}

/** Midi UTC : ajouter des jours ne fait jamais changer de date par erreur. */
function noon(day: Day): Date {
	return new Date(`${day}T12:00:00Z`);
}

/** De 1 (lundi) à 7 (dimanche). */
export function weekdayOf(day: Day): number {
	return noon(day).getUTCDay() || 7;
}

export function addDays(day: Day, count: number): Day {
	return new Date(noon(day).getTime() + count * DAY_MS).toISOString().slice(0, 10);
}

/** Le jour demandé, ou rien s'il n'existe pas au calendrier. */
function calendarDay(year: number, month: number, date: number): Day | undefined {
	const day = [
		String(year).padStart(4, '0'),
		String(month).padStart(2, '0'),
		String(date).padStart(2, '0')
	].join('-');
	const parsed = noon(day);
	// Un 31 février est refusé par `Date` ou reporté en mars : les deux sont écartés.
	const exists = !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(day);
	return exists ? day : undefined;
}

/** La prochaine occurrence d'un jour sans année, aujourd'hui compris. */
function nextOccurrence(month: number, date: number, today: Day): Day | undefined {
	const year = Number(today.slice(0, 4));
	// Huit ans au plus séparent deux 29 février.
	for (let offset = 0; offset <= 8; offset += 1) {
		const day = calendarDay(year + offset, month, date);
		if (day !== undefined && day >= today) {
			return day;
		}
	}
	return undefined;
}

function parseNumericDate(input: string, today: Day): Day | undefined {
	const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input);
	if (iso) {
		return calendarDay(Number(iso[1]), Number(iso[2]), Number(iso[3]));
	}
	const slashed = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/.exec(input);
	if (!slashed) {
		return undefined;
	}
	const [, date, month, year] = slashed;
	return year === undefined
		? nextOccurrence(Number(month), Number(date), today)
		: calendarDay(Number(year), Number(month), Number(date));
}

/** Comprend une échéance saisie ; une date invalide ou passée est refusée. */
export function parseDueDate(input: string, today: Day): Day | undefined {
	const text = input
		.trim()
		.toLowerCase()
		.normalize('NFD')
		.replace(/\p{M}/gu, '')
		.replaceAll('\u2019', "'");
	if (text === "aujourd'hui") {
		return today;
	}
	if (text === 'demain') {
		return addDays(today, 1);
	}
	const weekday = WEEKDAYS.indexOf(text) + 1;
	if (weekday > 0) {
		// Strictement après aujourd'hui : le même jour renvoie à la semaine suivante.
		return addDays(today, (weekday - weekdayOf(today) + 7) % 7 || 7);
	}
	const day = parseNumericDate(text, today);
	return day !== undefined && day >= today ? day : undefined;
}

function parisOffset(instant: number): number {
	return parisWall(new Date(instant)).getTime() - instant;
}

/** Le décalage de Paris à une heure murale donnée. */
function wallOffset(wall: number): number {
	// Deux passes pour les changements d'heure : 2 h 30 sautée ou répétée prend +01:00.
	return parisOffset(wall - parisOffset(wall));
}

/** L'heure murale de Paris d'une valeur Notion, ou rien pour un jour seul. */
function wallOf(value: string): Date | undefined {
	if (INSTANT.test(value)) {
		return parisWall(new Date(value));
	}
	return LOCAL.test(value) ? new Date(`${value}Z`) : undefined;
}

/** L'instant désigné par une valeur Notion, ou rien pour un jour seul. */
function instantOf(value: string): number | undefined {
	if (INSTANT.test(value)) {
		return Date.parse(value);
	}
	const wall = wallOf(value)?.getTime();
	return wall === undefined ? undefined : wall - wallOffset(wall);
}

/** La même heure de Paris un autre jour, avec le décalage de ce jour-là. */
function moveStart(start: string, day: Day): string {
	const time = wallOf(start)?.toISOString().slice(11, 23);
	if (time === undefined) {
		return day;
	}
	const hours = String(wallOffset(Date.parse(`${day}T${time}Z`)) / 3_600_000).padStart(2, '0');
	return `${day}T${time}+${hours}:00`;
}

/** Vrai si le début dépasse la fin ; au jour près dès que l'un des deux n'a pas d'heure. */
function isAfter(start: string, end: string): boolean {
	const from = instantOf(start);
	const to = instantOf(end);
	return from !== undefined && to !== undefined ? from > to : dueDay(start) > dueDay(end);
}

/** Change le jour de début : l'heure reste, une fin dépassée disparaît. */
export function moveDue(due: Due | undefined, day: Day): Due {
	if (!due) {
		return { start: day };
	}
	const start = moveStart(due.start, day);
	return due.end === undefined || isAfter(start, due.end) ? { start } : { start, end: due.end };
}
