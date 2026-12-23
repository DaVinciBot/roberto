import { describe, expect, it } from 'vitest';
import { ConfigError, DataError, describeError, TransientError } from '../../src/core/errors.js';
import { createLogger } from '../../src/core/logger.js';

function capture(level: Parameters<typeof createLogger>[0] = 'info') {
	const lines: string[] = [];
	const logger = createLogger(level, { write: (line: string) => lines.push(line) });
	return { logger, output: () => lines.join('') };
}

describe('createLogger', () => {
	it('masque les secrets et n’écrit pas le message d’une erreur', () => {
		const { logger, output } = capture();

		logger.error({ token: 'abc', err: describeError(new Error('Relancer Alice')) }, 'échec');

		expect(output()).toContain('échec');
		expect(output()).not.toMatch(/abc|Alice/);
	});

	it.each(['token', 'serviceRoleKey', 'authorization', 'url'])(
		'masque %s à la racine et dans un objet',
		(key) => {
			const { logger, output } = capture();

			logger.info({ [key]: 'valeur-racine', config: { [key]: 'valeur-imbriquee' } });

			expect(output()).toContain('[redacted]');
			expect(output()).not.toMatch(/valeur-racine|valeur-imbriquee/);
		}
	);

	it('écrit le niveau en toutes lettres et respecte le seuil', () => {
		const { logger, output } = capture('warn');

		logger.info('ignoré');
		logger.warn('gardé');

		expect(JSON.parse(output())).toMatchObject({
			level: 'warn',
			msg: 'gardé',
			service: 'roberto'
		});
	});

	it('crée un journal sur la sortie standard sans destination', () => {
		expect(createLogger('fatal').level).toBe('fatal');
	});
});

describe('describeError', () => {
	it.each([TransientError, DataError, ConfigError])('nomme %o', (type) => {
		expect(describeError(new type('détail'))).toEqual({ name: type.name });
	});

	it('garde un code texte ou numérique, jamais le message', () => {
		const withCode = (code: unknown): Error => Object.assign(new Error('Alice'), { code });

		expect(describeError(withCode('ENOENT'))).toEqual({ name: 'Error', code: 'ENOENT' });
		expect(describeError(withCode(50013))).toEqual({ name: 'Error', code: 50013 });
		expect(describeError(withCode({ contenu: 'Alice' }))).toEqual({ name: 'Error' });
	});

	it.each(['Alice', { message: 'Alice', code: 'x' }, null, undefined])(
		'ne recopie jamais une valeur qui n’est pas une erreur (%o)',
		(value) => {
			expect(describeError(value)).toEqual({ name: 'UnknownError' });
		}
	);
});
