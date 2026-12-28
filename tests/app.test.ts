import { Status } from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isConnected } from '../src/app.js';
import { ConfigError, TransientError } from '../src/core/errors.js';
import { createI18n } from '../src/core/i18n.js';
import { command, component } from './discord/fixtures.js';
import { job, module, never, settle, setup } from './support/app.js';
import {
	fakeAppGuild,
	fakeClient,
	fakeInteraction,
	GUILD_ID,
	type FakeInteractionOptions
} from './support/discord.js';

const i18n = createI18n({});

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe('démarrage', () => {
	it("suit l'ordre : sonde, connexion, serveur, commandes, modules, tâches", async () => {
		const run = vi.fn(() => Promise.resolve());
		const start = vi.fn(() => Promise.resolve());
		const { app, discord, guild, calls, note, exit, alert } = setup([
			module('a', { start, jobs: [job('purge', { run })] })
		]);
		discord.login.mockImplementation((token) => {
			calls.push('login');
			discord.becomeReady();
			return Promise.resolve(token);
		});
		discord.fetch.mockImplementation(() => {
			calls.push('guild');
			return Promise.resolve(guild.guild);
		});
		guild.fetch.mockImplementationOnce((options) => {
			calls.push('commands');
			return guild.fetch(options);
		});
		start.mockImplementation(() => note('module'));

		await app.start();

		expect(calls).toEqual(['listen', 'login', 'guild', 'commands', 'module']);
		expect(discord.login).toHaveBeenCalledWith('jeton-secret');
		expect(discord.fetch).toHaveBeenCalledWith(GUILD_ID);
		expect(start).toHaveBeenCalledWith(guild.guild);
		await vi.advanceTimersByTimeAsync(1000);
		expect(run).toHaveBeenCalledOnce();
		expect(alert).not.toHaveBeenCalled();
		expect(exit).not.toHaveBeenCalled();
		await app.stop();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('pose ses écouteurs avant la connexion, sans celui de débogage', async () => {
		const { app, discord } = setup();
		let listeners: number[] = [];
		discord.login.mockImplementation((token) => {
			listeners = ['interactionCreate', 'error', 'shardError', 'debug'].map((event) =>
				discord.events.listenerCount(event)
			);
			discord.becomeReady();
			return Promise.resolve(token);
		});

		await app.start();

		expect(listeners).toEqual([1, 1, 1, 0]);
		await app.stop();
	});

	it('passe les interactions au routeur', async () => {
		const { app, discord } = setup();
		await app.start();
		const { interaction, sent } = fakeInteraction({ commandName: 'inconnue' });

		discord.events.emit('interactionCreate', interaction);
		await settle();

		expect(sent).toHaveLength(1);
		await app.stop();
	});

	it.each([
		['error', 'discord'],
		['shardError', 'discord/shard']
	])("journalise et alerte l'événement %s", async (event, source) => {
		const { app, discord, sources, output, exit } = setup();

		discord.events.emit(event, new TypeError('jeton-secret'), 0);
		await settle();

		expect(sources()).toEqual([source]);
		expect(output()).toContain('TypeError');
		expect(output()).not.toContain('jeton-secret');
		expect(exit).not.toHaveBeenCalled();
		await app.stop();
	});

	it('alerte quand un shard ne se reconnectera plus', async () => {
		const { app, discord, alert } = setup();

		discord.events.emit('shardDisconnect', { code: 4014 }, 0);
		await settle();

		expect(alert.mock.calls[0]?.[0]).toMatchObject({
			source: 'discord/shard',
			error: { code: '4014' }
		});
		await app.stop();
	});

	it('refuse deux tâches de même nom dans deux modules', () => {
		expect(() => setup([module('a', { jobs: [job()] }), module('b', { jobs: [job()] })])).toThrow(
			ConfigError
		);
	});
});

const failure = () => Promise.reject(Object.assign(new TypeError('secret'), { code: 'X' }));

const DELAY_MS = 15 * 60_000;

/** Une application dont la connexion ou la lecture du serveur échoue. */
function failing(step: 'discord' | 'guild', modules: Parameters<typeof setup>[0] = []) {
	const context = setup(modules);
	const target = step === 'discord' ? context.discord.login : context.discord.fetch;
	target.mockImplementation(failure);
	return context;
}

describe('démarrage impossible', () => {
	it("arrête aussitôt le bot en 1 si la sonde n'écoute pas", async () => {
		const { app, discord, health, exit, sources, output } = setup();
		health.listen.mockImplementation(failure);

		await app.start();

		expect(sources()).toEqual(['startup/health']);
		expect(output()).not.toContain('secret');
		expect(discord.login).not.toHaveBeenCalled();
		expect(exit).toHaveBeenCalledExactlyOnceWith(1);
		expect(vi.getTimerCount()).toBe(0);
	});

	it.each(['discord', 'guild'] as const)(
		"attend 15 minutes, hors ligne, avant de sortir en 1 si l'étape %s échoue",
		async (step) => {
			const start = vi.fn(() => Promise.resolve());
			const context = failing(step, [module('a', { start })]);
			const { app, discord, health, exit, sources, entries, output } = context;

			const started = app.start();
			await vi.advanceTimersByTimeAsync(DELAY_MS - 1);

			expect(sources()).toEqual([`startup/${step}`]);
			expect(discord.destroy).toHaveBeenCalled();
			expect(isConnected(discord.client)).toBe(false);
			expect(health.close).not.toHaveBeenCalled();
			expect(exit).not.toHaveBeenCalled();
			expect(entries()).toContainEqual(
				expect.objectContaining({
					level: 'error',
					source: `startup/${step}`,
					delayMs: DELAY_MS,
					msg: 'démarrage impossible : nouvel essai après un redémarrage'
				})
			);
			await vi.advanceTimersByTimeAsync(1);
			await started;

			expect(start).not.toHaveBeenCalled();
			expect(output()).not.toContain('secret');
			expect(health.close).toHaveBeenCalledOnce();
			expect(exit).toHaveBeenCalledExactlyOnceWith(1);
			expect(vi.getTimerCount()).toBe(0);
		}
	);

	it('sort aussitôt en 1 sur un signal reçu pendant cette attente', async () => {
		const { app, health, exit } = failing('guild');
		const started = app.start();
		await settle();

		await app.stop();
		await started;

		expect(health.close).toHaveBeenCalledOnce();
		expect(exit).toHaveBeenCalledExactlyOnceWith(1);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("s'arrête comme d'habitude sur une erreur survenue pendant cette attente", async () => {
		const { app, exit, sources } = failing('discord');
		const started = app.start();
		await settle();

		await app.crash('process/uncaughtException', new Error());
		await started;

		expect(sources()).toEqual(['startup/discord', 'process/uncaughtException']);
		expect(exit).toHaveBeenCalledExactlyOnceWith(1);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('ne reste pas bloqué si la fermeture du client ne rend pas la main', async () => {
		const { app, discord, exit } = failing('guild');
		discord.destroy.mockImplementation(never);

		void app.start();
		await vi.advanceTimersByTimeAsync(DELAY_MS + 15_000);

		expect(exit).toHaveBeenCalledExactlyOnceWith(1);
	});

	it.each([
		["le client n'est jamais prêt", () => Promise.resolve('jeton')],
		['la connexion ne rend pas la main', never]
	])('abandonne après 30 secondes si %s', async (_, login) => {
		const { app, discord, exit, sources } = setup();
		discord.login.mockImplementation(login);

		const started = app.start();
		await vi.advanceTimersByTimeAsync(29_999);
		expect(sources()).toEqual([]);
		await vi.advanceTimersByTimeAsync(1);
		expect(sources()).toEqual(['startup/discord']);
		await vi.advanceTimersByTimeAsync(DELAY_MS);
		await started;

		expect(discord.fetch).not.toHaveBeenCalled();
		expect(exit).toHaveBeenCalledExactlyOnceWith(1);
	});

	it("n'interroge le serveur qu'une fois le client prêt", async () => {
		const { app, discord } = setup();
		discord.login.mockImplementation((token) => Promise.resolve(token));

		const started = app.start();
		await settle();
		expect(discord.fetch).not.toHaveBeenCalled();
		discord.becomeReady();
		await started;

		expect(discord.fetch).toHaveBeenCalledOnce();
		await app.stop();
	});
});

describe('démarrage dégradé', () => {
	it('journalise chaque problème et envoie une seule alerte pour tous', async () => {
		const permissions = { SendMessages: 'Écrire', EmbedLinks: 'Présenter' };
		const start = vi.fn(() => Promise.resolve());
		const { app, alert, sources, entries, exit } = setup([
			module('a', { start, jobs: [job('purge', { botPermissions: permissions })] })
		]);

		await app.start();

		expect(sources()).toEqual(['startup/check']);
		expect(alert.mock.calls[0]?.[0].error).toMatchObject({ code: '2' });
		const reference = alert.mock.calls[0]?.[0].reference;
		for (const name of ['SendMessages', 'EmbedLinks']) {
			expect(entries()).toContainEqual(
				expect.objectContaining({
					level: 'error',
					source: 'startup/check',
					reference,
					problem: `Permission ${name} manquante au bot. Fonctions touchées : a / purge.`
				})
			);
		}
		expect(start).toHaveBeenCalledOnce();
		expect(exit).not.toHaveBeenCalled();
		await app.stop();
	});

	it('continue quand les commandes ne sont pas enregistrées', async () => {
		const start = vi.fn(() => Promise.resolve());
		const { app, guild, sources, exit } = setup([module('a', { start })]);
		guild.fetch.mockImplementation(() => Promise.reject(new Error()));

		await app.start();

		expect(sources()).toEqual(['startup/commands']);
		expect(start).toHaveBeenCalledOnce();
		expect(exit).not.toHaveBeenCalled();
		await app.stop();
	});

	it("démarre les autres modules et les tâches quand l'un échoue", async () => {
		const run = vi.fn(() => Promise.resolve());
		const start = vi.fn(() => Promise.resolve());
		const { app, sources, exit } = setup([
			module('a', { start: () => Promise.reject(new Error()) }),
			module('b', { start, jobs: [job('purge', { run })] })
		]);

		await app.start();
		await vi.advanceTimersByTimeAsync(1000);

		expect(sources()).toEqual(['module/a']);
		expect(start).toHaveBeenCalledOnce();
		expect(run).toHaveBeenCalledOnce();
		expect(exit).not.toHaveBeenCalled();
		await app.stop();
	});

	it('journalise et alerte une tâche en échec, avec la même référence', async () => {
		const { app, alert, entries } = setup([
			module('a', { jobs: [job('purge', { run: () => Promise.reject(new RangeError()) })] })
		]);
		await app.start();

		await vi.advanceTimersByTimeAsync(1000);

		const reference = alert.mock.calls[0]?.[0].reference;
		expect(alert.mock.calls[0]?.[0].source).toBe('job/purge');
		expect(entries()).toContainEqual(expect.objectContaining({ source: 'job/purge', reference }));
		await app.stop();
	});
});

describe('connexion abandonnée', () => {
	/** Une application dont `login` reste en cours, au-delà des 30 secondes. */
	async function abandonedWhileLoggingIn() {
		const execute = vi.fn(() => Promise.resolve());
		const context = setup([
			module('menage', { commands: [{ ...command, kind: 'slash', execute }] })
		]);
		const login = { succeed: (): void => undefined, fail: (_error: Error): void => undefined };
		context.discord.login.mockImplementation(
			(token) =>
				new Promise<string>((resolve, reject) => {
					login.fail = reject;
					login.succeed = () => {
						context.discord.becomeReady();
						resolve(token);
					};
				})
		);
		const started = context.app.start();
		await vi.advanceTimersByTimeAsync(30_000);
		return { ...context, execute, login, started };
	}

	async function expectNothingRuns(
		context: Awaited<ReturnType<typeof abandonedWhileLoggingIn>>
	): Promise<void> {
		const fake = fakeInteraction({ commandName: 'clear' });
		context.discord.events.emit('interactionCreate', fake.interaction);
		await settle();

		expect(context.execute).not.toHaveBeenCalled();
		expect(fake.sent).toEqual([]);
	}

	it("ferme le client quand la connexion aboutit après le délai, et n'exécute rien", async () => {
		const context = await abandonedWhileLoggingIn();

		context.login.succeed();
		await settle();

		expect(context.discord.isOpen()).toBe(false);
		await expectNothingRuns(context);
		await context.app.stop();
		await context.started;
	});

	it('ferme aussitôt une connexion établie mais jamais prête', async () => {
		const { app, discord } = setup();
		discord.login.mockImplementation((token) => {
			discord.openGateway();
			return Promise.resolve(token);
		});
		const started = app.start();
		await vi.advanceTimersByTimeAsync(29_999);
		expect(discord.isOpen()).toBe(true);

		await vi.advanceTimersByTimeAsync(1);

		expect(discord.isOpen()).toBe(false);
		await app.stop();
		await started;
	});

	it("n'alerte qu'une fois si la connexion échoue après le délai", async () => {
		const context = await abandonedWhileLoggingIn();

		context.login.fail(new Error());
		await settle();

		expect(context.sources()).toEqual(['startup/discord']);
		await context.app.stop();
		await context.started;
	});

	it("s'arrête sans attendre une connexion toujours en cours", async () => {
		const context = await abandonedWhileLoggingIn();

		await context.app.stop();
		await context.started;

		expect(context.exit).toHaveBeenCalledExactlyOnceWith(1);
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe('modules isolés', () => {
	const unavailable = i18n.public('core:error.unavailable');

	/** Un module avec une commande, un bouton et une tâche, dont le test choisit le `start`. */
	function featured(name: string, start: () => Promise<void>) {
		const execute = vi.fn(() => Promise.resolve());
		const press = vi.fn(() => Promise.resolve());
		const run = vi.fn(() => Promise.resolve());
		const definition = module(name, {
			start,
			commands: [{ ...command, kind: 'slash', name, execute }],
			components: [{ ...component, kind: 'button', execute: press }],
			jobs: [job(`${name}-job`, { run })]
		});
		return { definition, execute, press, run };
	}

	async function send(context: ReturnType<typeof setup>, options: FakeInteractionOptions) {
		const fake = fakeInteraction(options);
		context.discord.events.emit('interactionCreate', fake.interaction);
		await settle();
		return fake.sent.map((message) => message.content);
	}

	it.each([
		['échoue', () => Promise.reject(new Error())],
		['dépasse 30 secondes', never]
	])('arrête le seul module dont le démarrage %s', async (_case, start) => {
		const broken = featured('a', start);
		const sound = featured('b', () => Promise.resolve());
		const context = setup([broken.definition, sound.definition]);

		const started = context.app.start();
		await vi.advanceTimersByTimeAsync(30_000);
		await started;
		await vi.advanceTimersByTimeAsync(1000);

		expect(context.sources()).toEqual(['module/a']);
		expect(broken.run).not.toHaveBeenCalled();
		expect(sound.run).toHaveBeenCalled();
		expect(await send(context, { commandName: 'a' })).toEqual([unavailable]);
		expect(await send(context, { kind: 'button', customId: 'a:confirm:' })).toEqual([unavailable]);
		expect(await send(context, { commandName: 'b' })).toEqual([]);
		expect(await send(context, { kind: 'button', customId: 'b:confirm:' })).toEqual([]);
		expect(broken.execute).not.toHaveBeenCalled();
		expect(broken.press).not.toHaveBeenCalled();
		expect(sound.execute).toHaveBeenCalledOnce();
		expect(sound.press).toHaveBeenCalledOnce();
		await context.app.stop();
	});

	it('rend disponible un module qui réussit après le délai', async () => {
		let finish: () => void = () => undefined;
		const late = featured('a', () => new Promise<void>((resolve) => (finish = resolve)));
		const context = setup([late.definition]);
		const started = context.app.start();
		await vi.advanceTimersByTimeAsync(30_000);
		await started;
		await vi.advanceTimersByTimeAsync(5000);
		expect(await send(context, { commandName: 'a' })).toEqual([unavailable]);
		expect(late.run).not.toHaveBeenCalled();

		finish();
		await vi.advanceTimersByTimeAsync(1000);

		expect(await send(context, { commandName: 'a' })).toEqual([]);
		expect(late.run).toHaveBeenCalledOnce();
		expect(context.sources()).toEqual(['module/a']);
		await context.app.stop();
	});

	it('reprend seul un module après une panne passagère, avec une seule alerte', async () => {
		let down = true;
		const start = () => (down ? Promise.reject(new TransientError('panne')) : Promise.resolve());
		const broken = featured('a', start);
		const sound = featured('b', () => Promise.resolve());
		const context = setup([broken.definition, sound.definition]);

		await context.app.start();
		await vi.advanceTimersByTimeAsync(5 * 60_000);
		expect(broken.run).not.toHaveBeenCalled();
		expect(sound.run).toHaveBeenCalled();
		expect(await send(context, { kind: 'button', customId: 'a:confirm:' })).toEqual([unavailable]);
		down = false;
		await vi.advanceTimersByTimeAsync(5 * 60_000);

		expect(broken.run).toHaveBeenCalled();
		expect(await send(context, { commandName: 'a' })).toEqual([]);
		expect(context.sources()).toEqual(['module/a']);
		await context.app.stop();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("répond indisponible tant que le démarrage du module n'est pas fini", async () => {
		let finish: () => void = () => undefined;
		const slow = featured('a', () => new Promise<void>((resolve) => (finish = resolve)));
		const context = setup([slow.definition]);
		const started = context.app.start();
		await settle();

		expect(await send(context, { commandName: 'a' })).toEqual([unavailable]);
		finish();
		await started;

		expect(await send(context, { commandName: 'a' })).toEqual([]);
		expect(slow.execute).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(1);
		await context.app.stop();
	});
});

describe('isConnected', () => {
	it('est faux avant que le client soit prêt, et pendant une reconnexion', () => {
		const { client, becomeReady, shard } = fakeClient(fakeAppGuild().guild);
		expect(isConnected(client)).toBe(false);

		becomeReady();
		expect(isConnected(client)).toBe(true);

		shard.status = Status.Connecting;
		expect(isConnected(client)).toBe(false);
	});
});
