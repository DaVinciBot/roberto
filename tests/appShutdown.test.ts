import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuditLog } from '../src/adapters/supabase/audit.js';
import type { RobertoClient } from '../src/adapters/supabase/client.js';
import { command } from './discord/fixtures.js';
import { job, module, never, settle, setup } from './support/app.js';
import { fakeInteraction } from './support/discord.js';

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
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

	it('attend les modules après les interactions, avant de fermer le client', async () => {
		let finish: () => void = () => undefined;
		const stop = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
		const { app, discord, exit } = setup([module('a', { stop })]);
		await app.start();

		const stopped = app.stop();
		await settle();
		expect(stop).toHaveBeenCalledOnce();
		expect(discord.destroy).not.toHaveBeenCalled();
		finish();
		await stopped;

		expect(discord.destroy).toHaveBeenCalledOnce();
		expect(exit).toHaveBeenCalledExactlyOnceWith(0);
	});

	it("attend l'arrêt des autres modules quand l'un échoue, alerte et sort en 1", async () => {
		let finish: () => void = () => undefined;
		const slow = () => new Promise<void>((resolve) => (finish = resolve));
		const { app, discord, exit, sources } = setup([
			module('a', { stop: () => Promise.reject(new Error()) }),
			module('b', { stop: slow })
		]);
		await app.start();

		const stopped = app.stop();
		await settle();
		expect(discord.destroy).not.toHaveBeenCalled();
		finish();
		await stopped;

		expect(sources()).toEqual(['shutdown/modules']);
		expect(exit).toHaveBeenCalledExactlyOnceWith(1);
	});

	it("force la sortie quand un module ne s'arrête pas", async () => {
		const { app, exit } = setup([module('a', { stop: never })]);
		await app.start();

		void app.stop();
		await vi.advanceTimersByTimeAsync(15_000);

		expect(exit).toHaveBeenCalledExactlyOnceWith(1);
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
		["échoue à cause de l'arrêt", undefined]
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

	it.each([
		['les commandes', 'échouent'],
		['un module', 'échoue']
	])("n'alerte pas quand %s %s à cause de l'arrêt", async (step) => {
		let fail: (error: Error) => void = () => undefined;
		const inFlight = () => new Promise<never>((_resolve, reject) => (fail = reject));
		const start = step === 'un module' ? inFlight : () => Promise.resolve();
		const { app, guild, sources, entries, exit } = setup([module('a', { start })]);
		if (step === 'les commandes') {
			guild.fetch.mockImplementation(inFlight);
		}

		const started = app.start();
		await settle();
		await app.stop();
		fail(new Error());
		await started;

		expect(sources()).toEqual([]);
		expect(entries()).toContainEqual(
			expect.objectContaining({ level: 'warn', msg: "démarrage interrompu par l'arrêt" })
		);
		expect(exit).toHaveBeenCalledExactlyOnceWith(0);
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

/** Alertes que le test termine lui-même, dans l'ordre de leur envoi. */
function heldAlerts(alert: ReturnType<typeof setup>['alert']) {
	const send: (() => void)[] = [];
	alert.mockImplementation(() => new Promise<void>((resolve) => send.push(resolve)));
	return send;
}

/** Une commande `clear` dont le test décide quand et comment elle finit. */
function heldCommand() {
	const held = { fail: (_error: Error): void => undefined };
	const execute = vi.fn(() => new Promise<void>((_resolve, reject) => (held.fail = reject)));
	const clear = module('menage', { commands: [{ ...command, kind: 'slash', execute }] });
	return { held, execute, clear };
}

const interaction = () => fakeInteraction({ commandName: 'clear' });

describe("alertes et interactions à l'arrêt", () => {
	it("attend l'alerte d'une interaction en échec", async () => {
		const failing = () => Promise.reject(new Error());
		const { app, discord, alert, exit } = setup([
			module('menage', { commands: [{ ...command, kind: 'slash', execute: failing }] })
		]);
		const send = heldAlerts(alert);
		await app.start();
		discord.events.emit('interactionCreate', interaction().interaction);
		await settle();

		const stopped = app.stop();
		await settle();
		expect(exit).not.toHaveBeenCalled();
		send[0]?.();
		await stopped;

		expect(exit).toHaveBeenCalledExactlyOnceWith(0);
	});

	it('attend aussi une alerte levée pendant cette attente', async () => {
		const { app, alert, exit } = setup();
		const send = heldAlerts(alert);

		void app.crash('premier', new Error());
		await settle();
		void app.crash('second', new Error());
		await settle();
		send[0]?.();
		await settle();
		expect(exit).not.toHaveBeenCalled();
		send[1]?.();
		await settle();

		expect(exit).toHaveBeenCalledExactlyOnceWith(1);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('sort au bout de 15 secondes si une alerte ne part jamais', async () => {
		const { app, alert, exit } = setup();
		alert.mockImplementation(never);

		void app.crash('process/uncaughtException', new Error());
		await vi.advanceTimersByTimeAsync(14_999);
		expect(exit).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);

		expect(exit).toHaveBeenCalledExactlyOnceWith(1);
	});

	it("attend l'alerte émise par un module", async () => {
		const { app, alert, exit } = setup(({ alerter }) => {
			const run = () => {
				void alerter.alert({ source: 'a', error: new Error(), reference: 'r' });
				return Promise.resolve();
			};
			return [module('a', { jobs: [job('purge', { run })] })];
		});
		const send = heldAlerts(alert);
		await app.start();
		await vi.advanceTimersByTimeAsync(1000);

		const stopped = app.stop();
		await settle();
		expect(exit).not.toHaveBeenCalled();
		send[0]?.();
		await stopped;

		expect(exit).toHaveBeenCalledExactlyOnceWith(0);
	});

	it("attend l'alerte émise par l'audit", async () => {
		const { app, alert, exit, reporter, logger } = setup();
		const send = heldAlerts(alert);
		const failing = { from: () => ({ insert: () => Promise.reject(new Error()) }) };
		const audit = createAuditLog(failing as unknown as RobertoClient, {
			alerter: reporter.alerter,
			logger
		});
		void audit.record({ actorId: '4000', action: 'essai', result: 'success' });
		await settle();

		const stopped = app.stop();
		await settle();
		expect(exit).not.toHaveBeenCalled();
		send[0]?.();
		await stopped;

		expect(exit).toHaveBeenCalledExactlyOnceWith(0);
	});

	it('laisse finir une interaction en cours avant de fermer le client', async () => {
		const { held, clear } = heldCommand();
		const { app, discord, sources, exit } = setup([clear]);
		await app.start();
		const fake = interaction();
		discord.events.emit('interactionCreate', fake.interaction);
		await settle();

		const stopped = app.stop();
		await settle();
		expect(discord.destroy).not.toHaveBeenCalled();
		held.fail(new Error());
		await stopped;

		expect(fake.sent).toHaveLength(1);
		expect(sources()).toEqual(['menage/clear']);
		expect(discord.destroy).toHaveBeenCalledOnce();
		expect(exit).toHaveBeenCalledExactlyOnceWith(0);
	});

	it("ignore les interactions reçues après la demande d'arrêt", async () => {
		const { held, execute, clear } = heldCommand();
		const { app, discord } = setup([clear]);
		await app.start();
		discord.events.emit('interactionCreate', interaction().interaction);
		await settle();

		const stopped = app.stop();
		const late = interaction();
		discord.events.emit('interactionCreate', late.interaction);
		await settle();
		held.fail(new Error());
		await stopped;

		expect(execute).toHaveBeenCalledOnce();
		expect(late.sent).toEqual([]);
	});

	it('sort au bout de 15 secondes si une interaction ne finit jamais', async () => {
		const { clear } = heldCommand();
		const { app, discord, exit } = setup([clear]);
		await app.start();
		discord.events.emit('interactionCreate', interaction().interaction);
		await settle();

		void app.stop();
		await vi.advanceTimersByTimeAsync(15_000);

		expect(exit).toHaveBeenCalledExactlyOnceWith(1);
	});
});
