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

/** Comme une erreur d'API : cause, et propriétés énumérables qui citent du contenu. */
function apiError(): Error {
	return Object.assign(new Error('Relancer Alice', { cause: new Error('cause Alice') }), {
		code: 50013,
		requestBody: { content: 'corps Alice' },
		url: 'https://api.example/Alice'
	});
}

type Log = ReturnType<typeof createLogger>;

const leaks: [string, (logger: Log) => void][] = [
	[
		'{ err }',
		(logger) => {
			logger.error({ err: apiError() }, 'échec');
		}
	],
	[
		'{ error }',
		(logger) => {
			logger.error({ error: apiError() }, 'échec');
		}
	],
	[
		'{ err } sans texte',
		(logger) => {
			logger.error({ err: apiError() });
		}
	],
	[
		'{ error } sans texte',
		(logger) => {
			logger.error({ error: apiError() });
		}
	],
	[
		'erreur seule',
		(logger) => {
			logger.error(apiError());
		}
	],
	[
		'erreur puis texte',
		(logger) => {
			logger.error(apiError(), 'échec');
		}
	],
	[
		'erreur sous une autre clé',
		(logger) => {
			logger.error({ reason: apiError() }, 'échec');
		}
	],
	[
		'erreur interpolée',
		(logger) => {
			logger.error({}, 'échec %o', apiError());
		}
	],
	[
		'erreur à la place du texte',
		(logger) => {
			logger.error({}, apiError() as unknown as string);
		}
	],
	[
		'objet brut sans texte',
		(logger) => {
			logger.error({ err: { message: 'Relancer Alice' } });
		}
	]
];

describe('createLogger face à une erreur brute', () => {
	describe.each([
		['racine', (logger: Log): Log => logger],
		['enfant', (logger: Log): Log => logger.child({ module: 'test' })]
	])('journal %s', (_, derive) => {
		it.each(leaks)('n’écrit que le nom et le code : %s', (_case, write) => {
			const { logger, output } = capture();

			write(derive(logger));

			expect(output()).toMatch(/"level":"error"/);
			expect(output()).not.toMatch(/Alice|stack|cause|requestBody/);
		});
	});

	it.each(['err', 'error'])('garde le nom et le code sous la clé %s', (key) => {
		const { logger, output } = capture();

		logger.error({ [key]: apiError() }, 'échec');

		expect(JSON.parse(output())).toMatchObject({ [key]: { name: 'Error', code: 50013 } });
	});

	it('range une erreur seule sous err', () => {
		const { logger, output } = capture();

		logger.error(apiError());

		expect(JSON.parse(output())).toMatchObject({ err: { name: 'Error', code: 50013 } });
	});

	it.each(['err', 'error'])('laisse passer une erreur déjà décrite sous %s', (key) => {
		const { logger, output } = capture();

		logger.error({ [key]: { name: 'DataError', code: 'x' } }, 'échec');
		logger.child({ [key]: describeError(new DataError('Alice')) }).error('échec');

		expect(output()).toContain(`"${key}":{"name":"DataError","code":"x"}`);
		expect(output()).toContain(`"${key}":{"name":"DataError"}`);
		expect(output()).not.toContain('Alice');
	});

	it.each(['err', 'error'])('protège aussi les champs fixes d’un enfant : %s', (key) => {
		const { logger, output } = capture();

		logger.child({ [key]: apiError() }).error('échec');

		expect(output()).toContain('50013');
		expect(output()).not.toMatch(/Alice|stack|cause|requestBody/);
	});
});

const nested: [string, (logger: Log) => void][] = [
	[
		'dans un objet',
		(logger) => {
			logger.error({ ctx: { err: apiError() } }, 'échec');
		}
	],
	[
		'dans un tableau',
		(logger) => {
			logger.error({ errors: [apiError()] }, 'échec');
		}
	],
	[
		'au fond',
		(logger) => {
			logger.error({ a: { b: [{ c: apiError() }] } }, 'échec');
		}
	],
	[
		'tableau en premier argument',
		(logger) => {
			logger.error([apiError(), { e: apiError() }]);
		}
	],
	[
		'interpolée dans un objet',
		(logger) => {
			logger.error({}, '%o', { e: apiError() });
		}
	],
	[
		'via toJSON',
		(logger) => {
			logger.error({ a: { toJSON: () => ({ e: apiError() }) } });
		}
	],
	[
		'champ fixe',
		(logger) => {
			logger.child({ reason: apiError() }).error('échec');
		}
	],
	[
		'champ fixe imbriqué',
		(logger) => {
			logger.child({ ctx: [apiError()] }).error('échec');
		}
	],
	[
		'petit-enfant',
		(logger) => {
			logger.child({}).child({ reason: apiError() }).error('échec');
		}
	],
	[
		'setBindings',
		(logger) => {
			const child = logger.child({});
			child.setBindings({ reason: apiError() });
			child.error('échec');
		}
	]
];

describe('createLogger face à une erreur imbriquée', () => {
	it.each(nested)('n’écrit que le nom et le code : %s', (_, write) => {
		const { logger, output } = capture();

		write(logger);

		expect(output()).toContain('50013');
		expect(output()).not.toMatch(/Alice|stack|cause|requestBody/);
	});

	it('garde un tableau et nettoie ses éléments', () => {
		const lines: unknown[] = [];
		const logger = createLogger('info', { write: (line: string) => lines.push(JSON.parse(line)) });

		logger.info([apiError(), 'deux']);

		expect(lines[0]).toMatchObject({ '0': { name: 'Error', code: 50013 }, '1': 'deux' });
	});

	it('survit aux cycles et borne la profondeur', () => {
		const { logger, output } = capture();
		const cycle: Record<string, unknown> = { id: 1 };
		cycle.self = cycle;
		let deep: unknown = { e: apiError(), texte: 'Alice' };
		for (let index = 0; index < 20; index += 1) {
			deep = { deep };
		}

		logger.info({ cycle, deep });
		logger.child({ cycle }).info('enfant');

		expect(output()).toContain('[tronqué]');
		expect(output()).not.toContain('Alice');
	});

	it('n’échoue pas sur un accesseur qui lève', () => {
		const { logger, output } = capture();
		const trap = {
			get value(): string {
				throw new Error('Alice');
			}
		};

		logger.info({ trap }, 'suite');

		expect(output()).toContain('suite');
		expect(output()).not.toContain('Alice');
	});

	it('ne touche ni aux dates, ni aux valeurs simples, ni à l’objet reçu', () => {
		const { logger, output } = capture();
		const fields = {
			at: new Date(0),
			list: [1, true, null],
			sub: { error: 'texte', id: '42' },
			token: 'abc'
		};

		logger.child({ since: new Date(0) }).info(fields);

		expect(JSON.parse(output())).toMatchObject({
			since: '1970-01-01T00:00:00.000Z',
			at: '1970-01-01T00:00:00.000Z',
			list: [1, true, null],
			sub: { error: 'texte', id: '42' }
		});
		expect(fields.token).toBe('abc');
	});
});

describe('createLogger face aux secrets', () => {
	it('les masque dans les champs fixes d’un enfant', () => {
		const { logger, output } = capture();

		logger.child({ token: 'secret-un', cfg: { url: 'secret-deux' } }).info('prêt');

		expect(output()).toContain('[redacted]');
		expect(output()).not.toMatch(/secret-/);
	});

	it.each(['token', 'serviceRoleKey', 'authorization', 'url'])(
		'masque %s à toute profondeur',
		(key) => {
			const { logger, output } = capture();

			logger.info({ a: { b: [{ [key]: 'secret-profond' }] } });
			logger.child({ a: { b: { [key]: 'secret-enfant' } } }).info('prêt');

			expect(output()).not.toMatch(/secret-/);
		}
	);
});
