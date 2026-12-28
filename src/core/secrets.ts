import { readFileSync } from 'node:fs';
import { ConfigError } from './errors.js';

/**
 * Lit le secret dans le fichier nommé par `<name>_FILE`, sans les blancs autour.
 * Renvoie `undefined` si la variable est absente ou vide.
 *
 * @throws {ConfigError} si le fichier est illisible ou vide. Le message ne cite
 * ni le chemin ni le contenu : un secret collé à la place du chemin sortirait.
 */
export function readSecret(env: NodeJS.ProcessEnv, name: string): string | undefined {
	const variable = `${name}_FILE`;
	const path = env[variable]?.trim();
	if (path === undefined || path === '') {
		return undefined;
	}

	let content: string;
	try {
		content = readFileSync(path, 'utf8').trim();
	} catch {
		throw new ConfigError(`${variable} : fichier de secret illisible`);
	}
	if (content === '') {
		throw new ConfigError(`${variable} : fichier de secret vide`);
	}
	return content;
}
