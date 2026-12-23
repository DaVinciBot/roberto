import { Status } from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isConnected } from '../src/app.js';
import { ConfigError } from '../src/core/errors.js';
import { job, module, never, settle, setup } from './support/app.js';
import { fakeAppGuild, fakeClient, fakeInteraction, GUILD_ID } from './support/discord.js';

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

describe('démarrage impossible', () => {
	const failure = () => Promise.reject(Object.assign(new TypeError('secret'), { code: 'X' }));

	it.each([
		["la sonde n'écoute pas", 'startup/health'],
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
		["le client n'est jamais prêt", () => Promise.resolve('jeton')],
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
