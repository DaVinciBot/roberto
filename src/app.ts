/*
 * Cycle de vie du bot : démarrage, arrêt et pannes. Tout lui est injecté ;
 * `main.ts` fournit les vraies dépendances, les signaux et la sortie.
 */

import { Events, Status, type Client, type Guild } from 'discord.js';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { HealthServer } from './adapters/health.js';
import type { Alerter } from './core/alerter.js';
import type { Config } from './core/config.js';
import { ConfigError, DataError, describeError, TransientError } from './core/errors.js';
import type { I18n } from './core/i18n.js';
import type { Logger } from './core/logger.js';
import { createScheduler, type Scheduler } from './core/scheduler.js';
import type { ModuleDefinition } from './discord/definitions.js';
import { createRouter } from './discord/router.js';
import { checkStartup } from './discord/startupCheck.js';
import { syncCommands } from './discord/sync.js';

const READY_TIMEOUT_MS = 30_000;
const SHUTDOWN_TIMEOUT_MS = 15_000;

interface AppDeps {
	modules: readonly ModuleDefinition[];
	i18n: I18n;
	logger: Logger;
	alerter: Alerter;
	client: Client;
	health: Pick<HealthServer, 'listen' | 'close'>;
	now: () => Date;
	exit: (code: number) => void;
}

interface State extends AppDeps {
	config: Pick<Config, 'discord'>;
	scheduler: Scheduler;
	/** Étape du démarrage, pour situer son échec. */
	step: 'health' | 'discord' | 'guild';
	/** Alertes parties, attendues avant de sortir. */
	alerts: Set<Promise<void>>;
	listening?: Promise<void>;
	stopping?: Promise<void>;
	stopRequested: Promise<void>;
	requestStop: () => void;
	failed: boolean;
}

export interface App {
	/** Ne rejette jamais : un démarrage impossible arrête le processus en 1. */
	start(): Promise<void>;
	/** Arrêt demandé : sortie 0. */
	stop(): Promise<void>;
	/** Erreur que rien n'a rattrapée : sortie 1. */
	crash(source: string, error: unknown): Promise<void>;
}

/** `isReady` reste vrai pendant une reconnexion : l'état des shards la révèle. */
export function isConnected(client: Client): boolean {
	return client.isReady() && client.ws.shards.every((shard) => shard.status === Status.Ready);
}

/** Journalise et alerte avec la même référence. `problem` : identifiants seulement. */
function report(app: State, source: string, error: unknown, problem?: string): void {
	const reference = randomUUID().slice(0, 8);
	const described = describeError(error);
	app.logger.error({ source, reference, error: described, problem }, 'panne signalée');
	const alert = Promise.resolve()
		.then(() => app.alerter.alert({ source, error, reference }))
		.catch((failure: unknown) => {
			app.logger.warn({ source, reference, error: describeError(failure) }, 'échec non signalé');
		});
	app.alerts.add(alert);
	void alert.then(() => app.alerts.delete(alert));
}

/** Une fonction : TypeScript garderait sinon la valeur lue avant un `await`. */
function stopping(app: State): boolean {
	return app.stopping !== undefined;
}

async function attempt(app: State, name: string, step: () => Promise<void>): Promise<void> {
	try {
		await step();
	} catch (error) {
		app.failed = true;
		report(app, `shutdown/${name}`, error);
	}
}

async function close(app: State): Promise<void> {
	app.requestStop();
	const deadline = setTimeout(() => {
		app.logger.error('arrêt trop long : sortie forcée');
		app.exit(1);
	}, SHUTDOWN_TIMEOUT_MS);
	await attempt(app, 'scheduler', () => app.scheduler.stop());
	await attempt(app, 'client', () => app.client.destroy());
	await attempt(app, 'health', async () => {
		// Fermée avant d'écouter, la sonde écouterait ensuite.
		await app.listening?.catch(() => undefined);
		await app.health.close();
	});
	await Promise.all(app.alerts);
	clearTimeout(deadline);
	app.logger.info('bot arrêté');
	app.exit(app.failed ? 1 : 0);
}

/** Un seul arrêt, quel que soit le nombre de demandes ; un échec l'emporte. */
function shutdown(app: State, failed: boolean): Promise<void> {
	app.failed ||= failed;
	app.stopping ??= close(app);
	return app.stopping;
}

/** Aucun écouteur de `debug` : ces messages peuvent citer le début du jeton. */
function attachListeners(app: State): void {
	const { discord } = app.config;
	const route = createRouter(
		{ guildId: discord.guildId, roles: { bureau: discord.bureauRoleId } },
		app
	);
	app.client.on(Events.InteractionCreate, (interaction) => void route(interaction));
	app.client.on(Events.Error, (error) => {
		report(app, 'discord', error);
	});
	app.client.on(Events.ShardError, (error) => {
		report(app, 'discord/shard', error);
	});
	// Code de fermeture sans reprise : le bot reste hors ligne.
	app.client.on(Events.ShardDisconnect, ({ code }) => {
		report(app, 'discord/shard', new DataError('shard déconnecté', String(code)));
	});
}

/** Se connecte et attend que le client soit prêt, sauf si l'arrêt est demandé. */
async function connect(app: State): Promise<void> {
	const ready = new Promise<void>((resolve) => {
		app.client.once(Events.ClientReady, () => {
			resolve();
		});
	});
	let timer: NodeJS.Timeout | undefined;
	const limit = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			reject(new TransientError('client Discord pas prêt à temps', 'ReadyTimeout'));
		}, READY_TIMEOUT_MS);
	});
	const connected = Promise.all([app.client.login(app.config.discord.token), ready]);
	try {
		await Promise.race([connected, limit, app.stopRequested]);
	} finally {
		clearTimeout(timer);
	}
}

/** Signale ce qui manque au serveur et enregistre les commandes, sans s'arrêter. */
async function prepare(app: State, guild: Guild): Promise<void> {
	for (const problem of checkStartup(guild, app.modules, app.config.discord.bureauRoleId)) {
		// Une source par problème, sinon l'alerte n'enverrait que le premier.
		report(app, `startup: ${problem}`, new DataError('contrôle de démarrage'), problem);
	}
	try {
		const commands = await syncCommands(guild, app.modules, app.i18n);
		app.logger.info({ commands }, 'commandes enregistrées');
	} catch (error) {
		report(app, 'startup/commands', error);
	}
}

async function startModules(app: State, guild: Guild): Promise<void> {
	for (const module of app.modules) {
		if (stopping(app)) {
			return;
		}
		try {
			await module.start?.(guild);
		} catch (error) {
			report(app, `module/${module.name}`, error);
		}
	}
}

/** Chaque attente peut recevoir une demande d'arrêt : rien ne démarre ensuite. */
async function boot(app: State): Promise<void> {
	app.listening = app.health.listen();
	await app.listening;
	if (stopping(app)) {
		return;
	}
	app.step = 'discord';
	await connect(app);
	if (stopping(app)) {
		return;
	}
	app.step = 'guild';
	const guild = await app.client.guilds.fetch(app.config.discord.guildId);
	if (stopping(app)) {
		return;
	}
	await prepare(app, guild);
	await startModules(app, guild);
	if (!stopping(app)) {
		app.scheduler.start();
		app.logger.info('bot démarré');
	}
}

async function start(app: State): Promise<void> {
	try {
		await boot(app);
	} catch (error) {
		if (stopping(app)) {
			app.logger.warn({ error: describeError(error) }, 'démarrage interrompu par l’arrêt');
			return;
		}
		report(app, `startup/${app.step}`, error);
		await shutdown(app, true);
	}
}

/** @throws {ConfigError} si les définitions des modules se contredisent. */
export function createApp(config: Pick<Config, 'discord'>, deps: AppDeps): App {
	let requestStop: () => void = () => undefined;
	const stopRequested = new Promise<void>((resolve) => {
		requestStop = resolve;
	});
	const app: State = {
		...deps,
		config,
		scheduler: createScheduler(
			deps.modules.flatMap((module) => module.jobs),
			{
				now: deps.now,
				onError: (job, error) => {
					report(app, `job/${job}`, error);
				}
			}
		),
		step: 'health',
		alerts: new Set(),
		stopRequested,
		requestStop,
		failed: false
	};
	attachListeners(app);
	return {
		start: () => start(app),
		stop: () => shutdown(app, false),
		crash: (source, error) => {
			report(app, source, error);
			return shutdown(app, true);
		}
	};
}

/** Le message d'une `ConfigError` est le nôtre et ne cite aucune valeur : il s'écrit. */
export function logStartupFailure(logger: Logger, error: unknown): void {
	const message = error instanceof ConfigError ? error.message : 'démarrage impossible';
	logger.fatal({ error: describeError(error) }, message);
}

/** Charge `.env` en développement seulement, s'il existe. */
export function loadDevelopmentEnv(
	env: NodeJS.ProcessEnv,
	path = '.env',
	load = (file: string): void => {
		process.loadEnvFile(file);
	}
): void {
	const mode = env.NODE_ENV ?? '';
	if ((mode === '' || mode === 'development') && existsSync(path)) {
		load(path);
	}
}
