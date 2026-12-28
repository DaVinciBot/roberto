/*
 * Compare des fichiers de langue à `fr.json`, qui fait référence : mêmes clés,
 * mêmes variables.
 */

const PLURAL = /_(zero|one|two|few|many|other)$/;
const VARIABLE = /\{\{-?\s*([^\s,}]+)/g;

function leaves(node: object, prefix = ''): [string, string][] {
	return Object.entries(node).flatMap(([name, value]: [string, unknown]) =>
		typeof value === 'object' && value !== null
			? leaves(value, `${prefix}${name}.`)
			: [[`${prefix}${name}`, String(value)] as [string, string]]
	);
}

/**
 * Variables de chaque clé. Les formes d'un pluriel comptent pour une seule clé :
 * leur liste change d'une langue à l'autre. Une clé n'est un pluriel que si sa
 * forme `_other` existe.
 */
function variablesByKey(locale: object): Map<string, Set<string>> {
	const entries = leaves(locale);
	const names = new Set(entries.map(([key]) => key));
	const keys = new Map<string, Set<string>>();
	for (const [key, text] of entries) {
		const base = key.replace(PLURAL, '');
		const name = names.has(`${base}_other`) ? base : key;
		const found = [...text.matchAll(VARIABLE)].map((match) => match[1] ?? '');
		keys.set(name, new Set([...(keys.get(name) ?? []), ...found]));
	}
	return keys;
}

const listed = (variables: Set<string>) => [...variables].sort().join(', ');

/** Écarts d'une langue avec le français, un par ligne ; vide si elle est conforme. */
export function localeDifferences(reference: object, other: object): string[] {
	const expected = variablesByKey(reference);
	const actual = variablesByKey(other);
	const differences: string[] = [];
	for (const [key, variables] of expected) {
		const found = actual.get(key);
		if (found === undefined) {
			differences.push(`clé manquante : ${key}`);
		} else if (listed(found) !== listed(variables)) {
			differences.push(`variables différentes : ${key}`);
		}
	}
	for (const key of actual.keys()) {
		if (!expected.has(key)) {
			differences.push(`clé en trop : ${key}`);
		}
	}
	return differences;
}
