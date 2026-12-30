/* Les saisies de `/rappels` : jours avant l'échéance et jours de relance. */

/** Deux mois : au-delà, ce n'est plus un rappel. */
const MAX_DAYS_BEFORE = 60;
/** De lundi (1) à dimanche (7), sous les noms que l'on saisit. */
const WEEKDAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
/** Le mot qui vide la liste. */
const NEVER = 'jamais';

/** Les valeurs d'une liste, vide pour « jamais » ; rien si l'une ne se comprend pas. */
function parseList(
	input: string,
	read: (word: string) => number | undefined
): number[] | undefined {
	const words = input
		.toLowerCase()
		.split(/[\s,;]+/)
		.filter((word) => word !== '');
	if (words.length === 1 && words[0] === NEVER) {
		return [];
	}
	const values = words.map(read);
	const known = values.filter((value) => value !== undefined);
	return words.length > 0 && known.length === words.length ? [...new Set(known)] : undefined;
}

/** Du plus lointain au jour même. */
export function parseDaysBefore(input: string): number[] | undefined {
	const days = parseList(input, (word) => {
		const count = /^\d{1,2}$/.test(word) ? Number(word) : undefined;
		return count !== undefined && count <= MAX_DAYS_BEFORE ? count : undefined;
	});
	return days?.sort((a, b) => b - a);
}

export function parseWeekdays(input: string): number[] | undefined {
	const days = parseList(input, (word) => {
		const index = WEEKDAYS.indexOf(word);
		return index === -1 ? undefined : index + 1;
	});
	return days?.sort((a, b) => a - b);
}
