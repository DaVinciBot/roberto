import { describe, expect, it } from 'vitest';
import type { Config } from '../../src/core/config.js';
import { ConfigError, DataError, describeError, TransientError } from '../../src/core/errors.js';
import { createLogger } from '../../src/core/logger.js';

function capture(level: Parameters<typeof createLogger>[0] = 'info') {
	const lines: string[] = [];
	const logger = createLogger(level, { write: (line: string) => lines.push(line) });
	return { logger, output: () => lines.join('') };
}

describe('createLogger', () => {
	it("masque les secrets et n'écrit pas le message d'une erreur", () => {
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
		"ne recopie jamais une valeur qui n'est pas une erreur (%o)",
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

describe('describeError face à une erreur piégée', () => {
	const trap = () => {
		throw new Error('Alice');
	};

	it.each(['name', 'code'])('ne lève pas quand lire `%s` lève', (property) => {
		const error = Object.defineProperty(new Error('Alice'), property, { get: trap });

		expect(describeError(error)).toEqual({ name: 'UnreadableError' });
	});

	it("ne recopie pas un nom qui n'est pas un texte", () => {
		const error = Object.assign(new Error('Alice'), { name: { contenu: 'Alice' } });

		expect(describeError(error)).toEqual({ name: 'UnreadableError' });
	});
});

describe('createLogger face à une erreur brute', () => {
	describe.each([
		['racine', (logger: Log): Log => logger],
		['enfant', (logger: Log): Log => logger.child({ module: 'test' })]
	])('journal %s', (_, derive) => {
		it.each(leaks)("n'écrit que le nom et le code : %s", (_case, write) => {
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

	it.each(['err', 'error'])("protège aussi les champs fixes d'un enfant : %s", (key) => {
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
	it.each(nested)("n'écrit que le nom et le code : %s", (_, write) => {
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

	it("n'échoue pas sur un accesseur qui lève", () => {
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

	it("ne touche ni aux dates, ni aux valeurs simples, ni à l'objet reçu", () => {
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
	it("les masque dans les champs fixes d'un enfant", () => {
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

describe('createLogger face aux noms de secrets', () => {
	const config: Config = {
		nodeEnv: 'production',
		port: 3000,
		logLevel: 'info',
		discord: {
			token: 'secret-jeton',
			applicationId: '000000000000000001',
			guildId: '000000000000000002',
			bureauRoleId: '000000000000000003'
		},
		supabase: { url: 'https://projet.supabase.example', serviceRoleKey: 'secret-cle' },
		alertWebhookUrl: 'https://alertes.example/secret-webhook'
	};

	it.each([
		['au premier niveau', config],
		['imbriquée', { a: { config } }]
	])("n'écrit aucun des trois secrets d'une configuration %s", (_, fields) => {
		const { logger, output } = capture();

		logger.info(fields, 'configuration');
		logger.child({ config }).info('enfant');

		expect(output()).not.toMatch(/secret-/);
		expect(output()).toContain('000000000000000002');
	});

	it.each([
		'Token',
		'notionToken',
		'refresh_token',
		'apikey',
		'apiKey',
		'clientSecret',
		'password',
		'alertWebhookUrl',
		'Authorization',
		'proxy-authorization',
		'URL'
	])('masque %s, quelle que soit sa casse', (key) => {
		const { logger, output } = capture();

		logger.info({ [key]: 'valeur-cachee' });

		expect(output()).not.toContain('valeur-cachee');
	});

	it('garde les champs que le bot journalise', () => {
		const { logger, output } = capture();
		const fields = {
			source: 'a',
			reference: 'b',
			destination: 'c',
			problem: 'd',
			commands: 'e',
			action: 'f',
			command: 'g',
			component: 'h',
			userId: 'i',
			interactionId: 'j',
			delayMs: 1
		};

		logger.info(fields);

		expect(JSON.parse(output())).toMatchObject(fields);
	});
});

/** Instance dont `toJSON` cache des champs que pino lirait sur l'objet lui-même. */
class Masked {
	readonly token = 'secret-instance';
	readonly reason = apiError();
	toJSON(): unknown {
		return { id: 1 };
	}
}

const trap = (): Record<string, unknown> => ({
	id: 'gardé',
	get bad(): string {
		throw new Error('Alice');
	}
});

const boom = (): never => {
	throw new Error('Alice');
};

function withToJson(): object {
	return Object.defineProperty(trap(), 'toJSON', { value: () => ({}) });
}

describe.each([
	['racine', (logger: Log): Log => logger],
	['enfant', (logger: Log): Log => logger.child({ module: 'test' })]
])('createLogger ne transmet à pino que ses propres données, journal %s', (_, derive) => {
	function run(write: (logger: Log) => void): string {
		const { logger, output } = capture();
		write(derive(logger));
		return output();
	}

	it.each<[string, (logger: Log) => void]>([
		[
			'premier argument',
			(logger) => {
				logger.info(new Masked(), 'm');
			}
		],
		[
			'imbriqué',
			(logger) => {
				logger.info({ s: new Masked() }, 'm');
			}
		],
		[
			'champs fixes',
			(logger) => {
				logger.child(new Masked()).info('m');
			}
		],
		[
			'littéral',
			(logger) => {
				logger.info({ token: 'secret', reason: apiError(), toJSON: () => ({ id: 1 }) });
			}
		]
	])("n'écrit que le résultat de toJSON : %s", (_case, write) => {
		const written = run(write);

		expect(written).toContain('"id":1');
		expect(written).not.toMatch(/secret|Alice|requestBody/);
	});

	it.each<[string, (logger: Log) => void]>([
		[
			'premier argument',
			(logger) => {
				logger.info(
					{
						get a(): string {
							return boom();
						},
						toJSON: () => ({})
					},
					'm'
				);
			}
		],
		[
			'accesseur sous toJSON',
			(logger) => {
				logger.info(withToJson(), 'm');
			}
		],
		[
			'toJSON qui lève',
			(logger) => {
				logger.info({ toJSON: boom }, 'm');
			}
		],
		[
			'champs fixes',
			(logger) => {
				logger.child({ toJSON: boom }).info('m');
			}
		],
		[
			'proxy',
			(logger) => {
				logger.info(new Proxy({}, { ownKeys: boom, get: boom }), 'm');
			}
		]
	])('ne lève jamais : %s', (_case, write) => {
		const written = run(write);

		expect(written).toContain('"msg":"m"');
		expect(written).not.toContain('Alice');
	});

	it.each<[string, (logger: Log) => void]>([
		[
			'objet journalisé',
			(logger) => {
				logger.info(trap(), 'm');
			}
		],
		[
			'champs fixes',
			(logger) => {
				logger.child(trap()).info('m');
			}
		]
	])("ne remplace que la clé dont l'accesseur lève : %s", (_case, write) => {
		expect(JSON.parse(run(write))).toMatchObject({ id: 'gardé', bad: '[tronqué]' });
	});

	it("lit les champs d'un objet dont toJSON renvoie this", () => {
		const self = {
			a: 1,
			token: 'secret',
			toJSON(): unknown {
				return this;
			}
		};

		const written = run((logger) => {
			logger.info({ s: self }, 'm');
		});

		expect(JSON.parse(written)).toMatchObject({ s: { a: 1, token: '[redacted]' } });
	});

	it('accepte les valeurs sans équivalent JSON', () => {
		const written = run((logger) => {
			logger.info({
				map: new Map([['token', 'secret']]),
				set: new Set(['secret']),
				big: 10n,
				date: new Date(Number.NaN),
				call: () => 'secret',
				symbol: Symbol('secret'),
				none: undefined
			});
			logger.child({ big: 10n, none: undefined }).info('m');
		});

		expect(written).toContain('"big":"10"');
		expect(written).toContain('"date":null');
		expect(written).not.toContain('secret');
	});

	it("ne modifie pas l'objet de l'appelant", () => {
		const reason = apiError();
		const fields = { token: 'abc', err: reason, list: [{ url: 'u' }] };

		run((logger) => {
			logger.info(fields);
			logger.child(fields).info('m');
		});

		expect(fields).toEqual({ token: 'abc', err: reason, list: [{ url: 'u' }] });
		expect(fields.err).toBe(reason);
		expect(reason.message).toBe('Relancer Alice');
	});
});
