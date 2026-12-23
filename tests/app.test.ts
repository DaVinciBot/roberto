import { Status } from 'discord.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, isConnected, loadDevelopmentEnv, logStartupFailure } from '../src/app.js';
import type { Alerter } from '../src/core/alerter.js';
import { ConfigError } from '../src/core/errors.js';
import { createI18n } from '../src/core/i18n.js';
import type { JobDefinition, ModuleDefinition } from '../src/discord/definitions.js';
import { captureLogger } from './adapters/support.js';
import {
	BUREAU_ROLE_ID,
	fakeAppGuild,
	fakeClient,
	fakeInteraction,
	GUILD_ID
} from './support/discord.js';

const CONFIG = {
	discord: {
		token: 'jeton-secret',
		applicationId: '1',
		guildId: GUILD_ID,
		bureauRoleId: BUREAU_ROLE_ID
	}
};

const job = (name = 'purge', changes: Partial<JobDefinition> = {}): JobDefinition => ({
	name,
	everyMs: 1000,
	description: 'Purge',
	botPermissions: {},
	intents: {},
	run: vi.fn(() => Promise.resolve()),
	...changes
});

const module = (name: string, changes: Partial<ModuleDefinition> = {}): ModuleDefinition => ({
	name,
	commands: [],
	components: [],
	jobs: [],
	...changes
});

function setup(modules: ModuleDefinition[] = [], guild = fakeAppGuild()) {
	const discord = fakeClient(guild.guild);
	const calls: string[] = [];
	const note = (call: string) => {
		calls.push(call);
		return Promise.resolve();
	};
	const health = {
		listen: vi.fn(() => note('listen')),
		close: vi.fn(() => note('close'))
	};
	const alert = vi.fn<Alerter['alert']>(() => Promise.resolve());
	const exit = vi.fn<(code: number) => void>();
	const { logger, entries, output } = captureLogger();
	const app = createApp(CONFIG, {
		modules,
		i18n: createI18n({}),
		logger,
		alerter: { alert },
		client: discord.client,
		health,
		now: () => new Date(),
		exit
	});
	const sources = () => alert.mock.calls.map(([input]) => input.source);
	return { app, discord, guild, health, alert, exit, entries, output, sources, calls, note };
}

/** Laisse passer les promesses en attente sans avancer l'horloge. */
const settle = () => vi.advanceTimersByTimeAsync(0);

const never = () => new Promise<never>(() => undefined);

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe('démarrage', () => {
	it('suit l’ordre : sonde, connexion, serveur, commandes, modules, tâches', async () => {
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

describe('démarrage impossible', () => {
	const failure = () => Promise.reject(Object.assign(new TypeError('secret'), { code: 'X' }));

	it.each([
		['la sonde n’écoute pas', 'startup/health'],
		['la connexion échoue', 'startup/discord'],
		['le serveur est introuvable', 'startup/guild']
	])('arrête le bot en 1 si %s', async (_, source) => {
		const start = vi.fn(() => Promise.resolve());
		const { app, discord, health, exit, sources, output } = setup([module('a', { start })]);
		if (source === 'startup/health') {
			health.listen.mockImplementation(failure);
		} else if (source === 'startup/discord') {
			discord.login.mockImplementation(failure);
		} else {
			discord.fetch.mockImplementation(failure);
		}

		await app.start();

		expect(sources()).toEqual([source]);
		expect(output()).toContain(source);
		expect(output()).not.toContain('secret');
		expect(start).not.toHaveBeenCalled();
		expect(discord.destroy).toHaveBeenCalledOnce();
		expect(health.close).toHaveBeenCalledOnce();
		expect(exit).toHaveBeenCalledExactlyOnceWith(1);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("ne se connecte pas si la sonde n'écoute pas", async () => {
		const { app, discord, health } = setup();
		health.listen.mockImplementation(failure);

		await app.start();

		expect(discord.login).not.toHaveBeenCalled();
	});

	it.each([
		['le client n’est jamais prêt', () => Promise.resolve('jeton')],
		['la connexion ne rend pas la main', never]
	])('abandonne après 30 secondes si %s', async (_, login) => {
		const { app, discord, exit, sources } = setup();
		discord.login.mockImplementation(login);

		const started = app.start();
		await vi.advanceTimersByTimeAsync(29_999);
		expect(exit).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		await started;

		expect(discord.fetch).not.toHaveBeenCalled();
		expect(sources()).toEqual(['startup/discord']);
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
	it('journalise et alerte chaque problème sous une source distincte, puis continue', async () => {
		const permissions = { SendMessages: 'Écrire', EmbedLinks: 'Présenter' };
		const start = vi.fn(() => Promise.resolve());
		const { app, sources, entries, exit } = setup([
			module('a', { start, jobs: [job('purge', { botPermissions: permissions })] })
		]);

		await app.start();

		expect(sources()).toHaveLength(2);
		expect(new Set(sources()).size).toBe(2);
		expect(sources()[0]).toContain('SendMessages');
		expect(entries()).toContainEqual(
			expect.objectContaining({
				level: 'error',
				problem: 'Permission EmbedLinks manquante au bot. Fonctions touchées : a / purge.'
			})
		);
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

describe('arrêt', () => {
	it('arrête les tâches, le client puis la sonde, et sort en 0', async () => {
		let finish: () => void = () => undefined;
		const run = () => new Promise<void>((resolve) => (finish = resolve));
		const { app, discord, exit, calls, note } = setup([
			module('a', { jobs: [job('purge', { run })] })
		]);
		discord.destroy.mockImplementation(() => note('destroy'));
		await app.start();
		await vi.advanceTimersByTimeAsync(1000);

		const stopped = app.stop();
		await settle();
		expect(discord.destroy).not.toHaveBeenCalled();
		finish();
		await stopped;

		expect(calls.slice(-2)).toEqual(['destroy', 'close']);
		expect(exit).toHaveBeenCalledExactlyOnceWith(0);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("ne s'arrête qu'une fois malgré un second signal", async () => {
		const { app, discord, health, exit } = setup();
		await app.start();

		await Promise.all([app.stop(), app.stop()]);
		await app.stop();

		expect(discord.destroy).toHaveBeenCalledOnce();
		expect(health.close).toHaveBeenCalledOnce();
		expect(exit).toHaveBeenCalledOnce();
	});

	it('passe à la suite quand une étape échoue, puis sort en 1', async () => {
		const { app, discord, health, exit, sources } = setup();
		discord.destroy.mockImplementation(() => Promise.reject(new Error()));
		await app.start();

		await app.stop();

		expect(health.close).toHaveBeenCalledOnce();
		expect(sources()).toEqual(['shutdown/client']);
		expect(exit).toHaveBeenCalledExactlyOnceWith(1);
	});

	it('sort en 1 après 15 secondes', async () => {
		const { app, discord, exit } = setup();
		discord.destroy.mockImplementation(never);
		await app.start();

		void app.stop();
		await vi.advanceTimersByTimeAsync(14_999);
		expect(exit).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);

		expect(exit).toHaveBeenCalledExactlyOnceWith(1);
	});

	it("attend l'envoi des alertes avant de sortir", async () => {
		let send: () => void = () => undefined;
		const { app, alert, exit } = setup();
		alert.mockImplementation(() => new Promise<void>((resolve) => (send = resolve)));

		void app.crash('process/uncaughtException', new Error());
		await settle();
		expect(exit).not.toHaveBeenCalled();
		send();
		await settle();

		expect(exit).toHaveBeenCalledExactlyOnceWith(1);
	});

	it('journalise, alerte, arrête et sort en 1 sur une erreur non rattrapée', async () => {
		const { app, discord, health, exit, sources, output } = setup();
		await app.start();

		await app.crash('process/unhandledRejection', new TypeError('secret'));

		expect(sources()).toEqual(['process/unhandledRejection']);
		expect(output()).not.toContain('secret');
		expect(discord.destroy).toHaveBeenCalledOnce();
		expect(health.close).toHaveBeenCalledOnce();
		expect(exit).toHaveBeenCalledExactlyOnceWith(1);
	});

	it('sort en 1 si une erreur survient pendant un arrêt demandé', async () => {
		const { app, exit } = setup();
		await app.start();

		await Promise.all([app.stop(), app.crash('process/uncaughtException', new Error())]);

		expect(exit).toHaveBeenCalledExactlyOnceWith(1);
	});

	it('survit à une alerte qui échoue', async () => {
		const { app, alert, exit } = setup();
		alert.mockImplementation(() => Promise.reject(new Error()));

		await app.crash('process/uncaughtException', new Error());

		expect(exit).toHaveBeenCalledExactlyOnceWith(1);
	});
});

describe('signal pendant le démarrage', () => {
	it('attend la sonde avant de la fermer, et ne se connecte pas', async () => {
		let listening: () => void = () => undefined;
		const { app, discord, health, exit } = setup();
		health.listen.mockImplementation(() => new Promise<void>((resolve) => (listening = resolve)));

		const started = app.start();
		const stopped = app.stop();
		await settle();
		expect(health.close).not.toHaveBeenCalled();
		listening();
		await Promise.all([started, stopped]);

		expect(discord.login).not.toHaveBeenCalled();
		expect(health.close).toHaveBeenCalledOnce();
		expect(exit).toHaveBeenCalledExactlyOnceWith(0);
	});

	it.each([
		['se poursuit', never],
		['échoue à cause de l’arrêt', undefined]
	])('sort en 0 quand la connexion %s', async (_, login) => {
		const { app, discord, exit, sources } = setup();
		let fail: (error: Error) => void = () => undefined;
		discord.login.mockImplementation(
			login ?? (() => new Promise<string>((_resolve, reject) => (fail = reject)))
		);
		discord.destroy.mockImplementation(() => {
			fail(new Error());
			return Promise.resolve();
		});

		const started = app.start();
		await settle();
		await app.stop();
		await started;

		expect(discord.fetch).not.toHaveBeenCalled();
		expect(sources()).toEqual([]);
		expect(exit).toHaveBeenCalledExactlyOnceWith(0);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('ne démarre ni les modules suivants ni les tâches', async () => {
		let finish: () => void = () => undefined;
		const first = () => new Promise<void>((resolve) => (finish = resolve));
		const second = vi.fn(() => Promise.resolve());
		const run = vi.fn(() => Promise.resolve());
		const { app, exit } = setup([
			module('a', { start: first }),
			module('b', { start: second, jobs: [job('purge', { run })] })
		]);

		const started = app.start();
		await settle();
		await app.stop();
		finish();
		await started;
		await vi.advanceTimersByTimeAsync(5000);

		expect(second).not.toHaveBeenCalled();
		expect(run).not.toHaveBeenCalled();
		expect(exit).toHaveBeenCalledExactlyOnceWith(0);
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

describe('logStartupFailure', () => {
	it('écrit la liste des variables fautives', () => {
		const { logger, entries } = captureLogger();
		const message = 'Configuration invalide :\n  - DISCORD_GUILD_ID : variable requise';

		logStartupFailure(logger, new ConfigError(message));

		expect(entries()).toContainEqual(expect.objectContaining({ level: 'fatal', msg: message }));
	});

	it("n'écrit pas le message d'une autre erreur", () => {
		const { logger, output } = captureLogger();

		logStartupFailure(logger, new TypeError('secret'));

		expect(output()).toContain('TypeError');
		expect(output()).not.toContain('secret');
	});
});

describe('loadDevelopmentEnv', () => {
	const folder = mkdtempSync(join(tmpdir(), 'roberto-'));
	const path = join(folder, '.env');
	writeFileSync(path, 'A=1\n');

	it.each([{}, { NODE_ENV: 'development' }, { NODE_ENV: '' }])(
		'charge le fichier en développement : %o',
		(env) => {
			const load = vi.fn();

			loadDevelopmentEnv(env, path, load);

			expect(load).toHaveBeenCalledExactlyOnceWith(path);
		}
	);

	it.each(['production', 'test'])('ne charge rien en %s', (NODE_ENV) => {
		const load = vi.fn();

		loadDevelopmentEnv({ NODE_ENV }, path, load);

		expect(load).not.toHaveBeenCalled();
	});

	it("se passe d'un fichier absent", () => {
		const load = vi.fn();

		loadDevelopmentEnv({}, join(folder, 'absent'), load);

		expect(load).not.toHaveBeenCalled();
		rmSync(folder, { recursive: true });
	});
});
