import { pino, type DestinationStream, type LogFn, type Logger, type LoggerOptions } from 'pino';
import type { Config } from './config.js';
import { describeError } from './errors.js';

export type { Logger };

const SECRET_KEYS = ['token', 'serviceRoleKey', 'authorization', 'url'];
const ERROR_KEYS = ['err', 'error'];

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

/** Ce qui peut être écrit sous `err` ou `error`. */
function safeError(value: unknown): unknown {
	return value === undefined || isDescribed(value) ? value : describeError(value);
}

/** Remplace une erreur brute par sa description, où qu'elle soit parmi les arguments. */
function safeArgument(argument: unknown): unknown {
	return argument instanceof Error ? describeError(argument) : argument;
}

/**
 * Nettoie le premier argument avant que pino ne le lise : sans texte, il
 * recopierait le message de l'erreur dans `msg`.
 */
function safeFields(first: unknown): unknown {
	if (first instanceof Error) {
		return { err: describeError(first) };
	}
	if (typeof first !== 'object' || first === null) {
		return first;
	}
	return Object.fromEntries(
		Object.entries(first).map(([key, value]) => [
			key,
			ERROR_KEYS.includes(key) ? safeError(value) : safeArgument(value)
		])
	);
}

/**
 * Journal JSON. Les clés sensibles sont masquées à la racine et au premier
 * niveau ; d'une erreur ne sortent que le nom et le code. Les enfants en héritent.
 */
export function createLogger(level: Config['logLevel'], destination?: DestinationStream): Logger {
	const options: LoggerOptions = {
		level,
		base: { service: 'roberto' },
		timestamp: pino.stdTimeFunctions.isoTime,
		formatters: { level: (label) => ({ level: label }) },
		redact: {
			paths: SECRET_KEYS.flatMap((key) => [key, `*.${key}`]),
			censor: '[redacted]'
		},
		// Les champs fixes d'un enfant ne passent que par les sérialiseurs.
		serializers: Object.fromEntries(ERROR_KEYS.map((key) => [key, safeError])),
		hooks: {
			logMethod(args, method) {
				const [first, ...rest] = args as unknown[];
				method.apply(this, [safeFields(first), ...rest.map(safeArgument)] as Parameters<LogFn>);
			}
		}
	};
	return destination === undefined ? pino(options) : pino(options, destination);
}
