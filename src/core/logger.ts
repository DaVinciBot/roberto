import { pino, type DestinationStream, type Logger, type LoggerOptions } from 'pino';
import type { Config } from './config.js';
import { describeError } from './errors.js';

export type { Logger };

/** Fins de nom qui désignent un secret, en minuscules : `apiKey`, `alertWebhookUrl`… */
const SECRET_SUFFIXES = ['token', 'key', 'secret', 'password', 'webhookurl', 'authorization'];
const ERROR_KEYS = new Set(['err', 'error']);
const MAX_DEPTH = 8;
const TRUNCATED = '[tronqué]';

/** La casse ne compte pas. `url` seul est masqué : celle d'un webhook le porte. */
function isSecretKey(key: string): boolean {
	const name = key.toLowerCase();
	return name === 'url' || SECRET_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

/** Vrai pour le résultat de `describeError` : `{ name, code? }` et rien d'autre. */
function isDescribed(value: unknown): boolean {
	if (typeof value !== 'object' || value === null) {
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

/**
 * Copie une valeur en données neuves, erreurs décrites et secrets masqués : pino
 * ne reçoit jamais un objet de l'appelant. La lecture est différée pour qu'un
 * accesseur qui lève ne coûte que sa clé et n'atteigne pas l'appelant.
 */
function clean(read: () => unknown, ancestors: readonly object[] = []): unknown {
	try {
		return copy(read(), ancestors);
	} catch {
		return TRUNCATED;
	}
}

function copy(value: unknown, ancestors: readonly object[]): unknown {
	if (typeof value === 'bigint') {
		return String(value);
	}
	if (typeof value === 'function' || typeof value === 'symbol') {
		return undefined;
	}
	if (typeof value !== 'object' || value === null) {
		return value;
	}
	if (ancestors.length >= MAX_DEPTH || ancestors.includes(value)) {
		return TRUNCATED;
	}
	const path = [...ancestors, value];
	if (value instanceof Error) {
		return clean(() => describeError(value), path);
	}
	// `toJSON` (dates comprises) dit ce qui s'écrit, sauf s'il renvoie l'objet lui-même.
	if ('toJSON' in value && typeof value.toJSON === 'function') {
		const json: unknown = Reflect.apply(value.toJSON, value, []);
		if (json !== value) {
			return clean(() => json, path);
		}
	}
	if (Array.isArray(value)) {
		return Array.from({ length: value.length }, (_, index) => clean(() => value[index], path));
	}
	return Object.fromEntries(
		Object.keys(value).map((key) => {
			const field = clean(() => Reflect.get(value, key), path);
			return [key, isSecretKey(key) && field !== undefined ? '[redacted]' : field];
		})
	);
}

/**
 * Nettoie l'objet d'une ligne de journal ou les champs fixes d'un enfant. Sous
 * `err` et `error` au premier niveau, seule une erreur décrite s'écrit.
 */
function cleanFields(fields: unknown): object {
	const cleaned = clean(() => (fields instanceof Error ? { err: fields } : fields));
	if (typeof cleaned !== 'object' || cleaned === null) {
		return {};
	}
	if (Array.isArray(cleaned)) {
		return cleaned as unknown[];
	}
	return Object.fromEntries(
		Object.entries(cleaned).map(([key, value]: [string, unknown]) => {
			const raw = ERROR_KEYS.has(key) && value !== undefined && !isDescribed(value);
			return [key, raw ? describeError(value) : value];
		})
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
				const isObject = typeof first === 'object' && first !== null;
				const safe = [
					isObject ? cleanFields(first) : clean(() => first),
					...rest.map((argument) => clean(() => argument))
				];
				method.apply(this, safe as Parameters<typeof method>);
			}
		}
	};
	return guardBindings(destination === undefined ? pino(options) : pino(options, destination));
}
