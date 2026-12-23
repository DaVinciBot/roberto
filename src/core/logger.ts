import { pino, type DestinationStream, type Logger, type LoggerOptions } from 'pino';
import type { Config } from './config.js';
import { describeError } from './errors.js';

export type { Logger };

const SECRET_KEYS = new Set(['token', 'serviceRoleKey', 'authorization', 'url']);
const ERROR_KEYS = new Set(['err', 'error']);
const MAX_DEPTH = 8;
const TRUNCATED = '[tronqué]';

/** Vrai pour le résultat de `describeError` : `{ name, code? }` et rien d'autre. */
function isDescribed(value: unknown): boolean {
	if (typeof value !== 'object' || value === null || value instanceof Error) {
		return false;
	}
	return (
		'name' in value &&
		Object.entries(value).every(
			([key, field]) =>
				(key === 'name' && typeof field === 'string') ||
				(key === 'code' && (typeof field === 'string' || typeof field === 'number'))
		)
	);
}

/** Ce qui peut être écrit sous `err` ou `error` au premier niveau. */
function safeError(value: unknown): unknown {
	return value === undefined || isDescribed(value) ? value : describeError(value);
}

/**
 * Décrit les erreurs et masque les secrets, à toute profondeur. L'objet reçu
 * n'est pas modifié, et il est rendu tel quel s'il n'y avait rien à retirer.
 */
function clean(value: unknown, ancestors: readonly object[] = []): unknown {
	if (value instanceof Error) {
		return describeError(value);
	}
	if (typeof value !== 'object' || value === null) {
		return value;
	}
	if (ancestors.length >= MAX_DEPTH || ancestors.includes(value)) {
		return TRUNCATED;
	}
	const path = [...ancestors, value];
	try {
		// `JSON.stringify` écrirait le résultat de `toJSON` : c'est lui qu'on inspecte.
		if ('toJSON' in value && typeof value.toJSON === 'function') {
			const json: unknown = Reflect.apply(value.toJSON, value, []);
			const cleaned = clean(json, path);
			return cleaned === json ? value : cleaned;
		}
		if (Array.isArray(value)) {
			const items = value.map((item) => clean(item, path));
			return items.some((item, index) => item !== value[index]) ? items : value;
		}
		const entries = Object.entries(value).map(([key, field]: [string, unknown]) => {
			const secret = SECRET_KEYS.has(key) && field !== undefined;
			return { key, field, cleaned: secret ? '[redacted]' : clean(field, path) };
		});
		if (entries.every(({ field, cleaned }) => cleaned === field)) {
			return value;
		}
		return Object.fromEntries(entries.map(({ key, cleaned }) => [key, cleaned]));
	} catch {
		// Un accesseur ou un `toJSON` qui lève ne doit pas faire échouer l'appelant.
		return TRUNCATED;
	}
}

/** Nettoie l'objet d'une ligne de journal ou les champs fixes d'un enfant. */
function cleanFields(fields: unknown): unknown {
	if (fields instanceof Error) {
		return { err: describeError(fields) };
	}
	const cleaned = clean(fields);
	if (typeof cleaned !== 'object' || cleaned === null || Array.isArray(cleaned)) {
		return cleaned;
	}
	return Object.fromEntries(
		Object.entries(cleaned).map(([key, value]: [string, unknown]) => [
			key,
			ERROR_KEYS.has(key) ? safeError(value) : value
		])
	);
}

/**
 * pino n'offre aucun crochet sur les champs fixes d'un enfant : on enveloppe
 * `child` et `setBindings`, dont les enfants héritent.
 */
function guardBindings(logger: Logger): Logger {
	for (const method of ['child', 'setBindings'] as const) {
		const original: unknown = Reflect.get(logger, method);
		Reflect.set(logger, method, function (this: Logger, bindings: unknown, options?: unknown) {
			return Reflect.apply(original as () => unknown, this, [
				cleanFields(bindings),
				options
			]) as unknown;
		});
	}
	return logger;
}

/**
 * Journal JSON. Les secrets sont masqués ; d'une erreur ne sortent que le nom et
 * le code. Les enfants en héritent.
 */
export function createLogger(level: Config['logLevel'], destination?: DestinationStream): Logger {
	const options: LoggerOptions = {
		level,
		base: { service: 'roberto' },
		timestamp: pino.stdTimeFunctions.isoTime,
		formatters: { level: (label) => ({ level: label }) },
		hooks: {
			// Avant que pino ne lise les arguments : sans texte, il recopierait le
			// message de l'erreur dans `msg`.
			logMethod(args, method) {
				const [first, ...rest] = args as unknown[];
				const safe = [cleanFields(first), ...rest.map((argument) => clean(argument))];
				method.apply(this, safe as Parameters<typeof method>);
			}
		}
	};
	return guardBindings(destination === undefined ? pino(options) : pino(options, destination));
}
