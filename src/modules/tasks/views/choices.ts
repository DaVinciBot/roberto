/* Les propositions de la saisie semi-automatique, tirées d'une liste nommée. */

import { clip } from '../drafts.js';
import type { Named } from '../store.js';

/** Limites de Discord pour les propositions. */
const MAX_CHOICES = 25;
const MAX_CHOICE_NAME = 100;

/** Sans casse ni accents. */
const folded = (text: string): string =>
	text
		.normalize('NFD')
		.replace(/\p{Diacritic}/gu, '')
		.toLowerCase();

/** Un nom vide est refusé par Discord : l'identifiant le remplace. */
const choiceName = ({ id, name }: Named): string => clip(name, MAX_CHOICE_NAME) || id;

/** Ceux dont le nom contient la saisie, par ordre alphabétique, 25 au plus. */
export function namedChoices(
	items: readonly Named[],
	typed: string
): { name: string; value: string }[] {
	const wanted = folded(typed);
	return items
		.filter(({ name }) => folded(name).includes(wanted))
		.sort((one, other) => one.name.localeCompare(other.name, 'fr'))
		.slice(0, MAX_CHOICES)
		.map((item) => ({ name: choiceName(item), value: item.id }));
}
