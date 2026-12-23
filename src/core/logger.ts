import { pino, type DestinationStream, type Logger, type LoggerOptions } from 'pino';
import type { Config } from './config.js';

export type { Logger };

const SECRET_KEYS = ['token', 'serviceRoleKey', 'authorization', 'url'];

/** Journal JSON. Les clés sensibles sont masquées à la racine et au premier niveau. */
export function createLogger(level: Config['logLevel'], destination?: DestinationStream): Logger {
	const options: LoggerOptions = {
		level,
		base: { service: 'roberto' },
		timestamp: pino.stdTimeFunctions.isoTime,
		formatters: { level: (label) => ({ level: label }) },
		redact: {
			paths: SECRET_KEYS.flatMap((key) => [key, `*.${key}`]),
			censor: '[redacted]'
		}
	};
	return destination === undefined ? pino(options) : pino(options, destination);
}
