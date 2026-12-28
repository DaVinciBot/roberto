/*
 * Cycle de vie du bot : démarrage, arrêt et pannes. Tout lui est injecté ;
 * `main.ts` fournit les vraies dépendances, les signaux et la sortie.
 */

import { Events, Status, type Client, type Guild } from 'discord.js';
import type { HealthServer } from './adapters/health.js';
import type { Config } from './core/config.js';
import { DataError, describeError, TransientError } from './core/errors.js';
import type { I18n } from './core/i18n.js';
import type { Logger } from './core/logger.js';
import { newReference } from './core/reference.js';
import { createScheduler, type Scheduler } from './core/scheduler.js';
import type { ModuleDefinition } from './discord/definitions.js';
import { createRouter } from './discord/router.js';
import { checkStartup } from './discord/startupCheck.js';
import { syncCommands } from './discord/sync.js';
import { createModuleLifecycle } from './modules.js';
import { createPending, type Pending, type Reporter } from './reporting.js';

const READY_TIMEOUT_MS = 30_000;
const SHUTDOWN_TIMEOUT_MS = 15_000;
/** Sans Discord ni serveur, redémarrer aussitôt bouclerait : alertes et sessions en rafale. */
const RESTART_DELAY_MS = 15 * 60_000;

interface AppDeps {
	modules: readonly ModuleDefinition[];
	i18n: I18n;
	logger: Logger;
	/** Suit les alertes, les siennes et celles des modules, attendues avant de sortir. */
	reporter: Reporter;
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
	lifecycle: ReturnType<typeof createModuleLifecycle>;
	/** Le démarrage a échoué : plus aucune interaction, et le client est fermé. */
	abandoned: boolean;
	/** Finit avec `login`, réussi ou non. */
	loginSettled: Promise<void>;
	/** Interactions en cours : elles répondent avant la fermeture du client. */
	interactions: Pending;
	listening?: Promise<void>;
	stopping?: Promise<void>;
	stopRequested: Promise<void>;
	requestStop: () => void;
	failed: boolean;
}

export interface App {
	/** Ne rejette jamais : un démarrage impossible finit par sortir en 1. */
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

/** Une fonction : TypeScript garderait sinon la valeur lue avant un `await`. */
function stopping(app: State): boolean {
	return app.stopping !== undefined;
}

async function attempt(app: State, name: string, step: () => Promise<void>): Promise<void> {
	try {
		await step();
	} catch (error) {
		app.failed = true;
		app.reporter.report(`shutdown/${name}`, error);
	}
}

async function close(app: State): Promise<void> {
	app.requestStop();
	const deadline = setTimeout(() => {
		app.logger.error('arrêt trop long : sortie forcée');
		app.exit(1);
	}, SHUTDOWN_TIMEOUT_MS);
	// Demandé tout de suite : plus rien ne commence en fond pendant les attentes.
	const modules = attempt(app, 'modules', () => app.lifecycle.stop());
	await attempt(app, 'scheduler', () => app.scheduler.stop());
	await attempt(app, 'interactions', () => app.interactions.drain());
	await modules;
	await attempt(app, 'client', () => app.client.destroy());
	await attempt(app, 'health', async () => {
		// Fermée avant d'écouter, la sonde écouterait ensuite.
		await app.listening?.catch(() => undefined);
		await app.health.close();
	});
	await app.reporter.drain();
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
		{ ...app, alerter: app.reporter.alerter, isAvailable: app.lifecycle.isAvailable }
	);
	app.client.on(Events.InteractionCreate, (interaction) => {
		if (!stopping(app) && !app.abandoned) {
			app.interactions.add(route(interaction));
		}
	});
	app.client.on(Events.Error, (error) => {
		app.reporter.report('discord', error);
	});
	app.client.on(Events.ShardError, (error) => {
		app.reporter.report('discord/shard', error);
	});
	// Code de fermeture sans reprise : le bot reste hors ligne.
	app.client.on(Events.ShardDisconnect, ({ code }) => {
		app.reporter.report('discord/shard', new DataError('shard déconnecté', String(code)));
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
	const login = app.client.login(app.config.discord.token);
	app.loginSettled = login.then(
		() => undefined,
		// Traité par `connected`.
		() => undefined
	);
	const connected = Promise.all([login, ready]);
	try {
		await Promise.race([connected, limit, app.stopRequested]);
	} finally {
		clearTimeout(timer);
	}
}

/** Une ligne par problème, mais une seule alerte : une rafale atteindrait la limite de Discord. */
function checkServer(app: State, guild: Guild): void {
	const problems = checkStartup(guild, app.modules, app.config.discord.bureauRoleId);
	if (problems.length === 0) {
		return;
	}
	const source = 'startup/check';
	const reference = newReference();
	for (const problem of problems) {
		app.logger.error({ source, reference, problem }, 'problème au démarrage');
	}
	const error = new DataError('contrôle de démarrage', String(problems.length));
	app.reporter.report(source, error, reference);
}

/** Pendant un arrêt, un appel en cours échoue à cause de lui : ce n'est pas une panne. */
function startupFailed(app: State, source: string, error: unknown): boolean {
	if (stopping(app)) {
		const described = describeError(error);
		app.logger.warn({ source, error: described }, "démarrage interrompu par l'arrêt");
		return false;
	}
	app.reporter.report(source, error);
	return true;
}

/** Signale ce qui manque au serveur et enregistre les commandes, sans s'arrêter. */
async function prepare(app: State, guild: Guild): Promise<void> {
	checkServer(app, guild);
	try {
		const commands = await syncCommands(guild, app.modules, app.i18n);
		app.logger.info({ commands }, 'commandes enregistrées');
	} catch (error) {
		startupFailed(app, 'startup/commands', error);
	}
}

async function startModules(app: State, guild: Guild): Promise<void> {
	for (const module of app.modules) {
		if (stopping(app)) {
			return;
		}
		await app.lifecycle.start(module, guild);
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

/**
 * Seul le premier `destroy` de discord.js agit : appelé pendant `login`, il
 * laisserait la passerelle s'ouvrir ensuite. Sans l'attendre : ni une connexion
 * ni une fermeture bloquée ne doivent empêcher la sortie.
 */
function closeAbandoned(app: State): void {
	void app.loginSettled.then(() => attempt(app, 'client', () => app.client.destroy()));
}

/** Client fermé, donc `/health` à 503. Un arrêt ou une panne coupe l'attente. */
async function holdBeforeRestart(app: State): Promise<void> {
	// Un signal reçu pendant l'attente arrête un démarrage qui a échoué : sortie 1.
	app.failed = true;
	app.abandoned = true;
	app.logger.error(
		{ source: `startup/${app.step}`, delayMs: RESTART_DELAY_MS },
		'démarrage impossible : nouvel essai après un redémarrage'
	);
	closeAbandoned(app);
	let timer: NodeJS.Timeout | undefined;
	const delay = new Promise<void>((resolve) => {
		timer = setTimeout(resolve, RESTART_DELAY_MS);
	});
	await Promise.race([delay, app.stopRequested]);
	clearTimeout(timer);
}

async function start(app: State): Promise<void> {
	try {
		await boot(app);
	} catch (error) {
		if (!startupFailed(app, `startup/${app.step}`, error)) {
			return;
		}
		if (app.step !== 'health') {
			await holdBeforeRestart(app);
		}
		await shutdown(app, true);
	}
}

/** @throws {ConfigError} si les définitions des modules se contredisent. */
export function createApp(config: Pick<Config, 'discord'>, deps: AppDeps): App {
	let requestStop: () => void = () => undefined;
	const stopRequested = new Promise<void>((resolve) => {
		requestStop = resolve;
	});
	const lifecycle = createModuleLifecycle(deps.modules, {
		logger: deps.logger,
		onFailure: (module, error) => {
			startupFailed(app, `module/${module}`, error);
		}
	});
	const app: State = {
		...deps,
		config,
		lifecycle,
		scheduler: createScheduler(lifecycle.jobs, {
			now: deps.now,
			onError: (job, error) => {
				deps.reporter.report(`job/${job}`, error);
			}
		}),
		step: 'health',
		abandoned: false,
		loginSettled: Promise.resolve(),
		interactions: createPending(),
		stopRequested,
		requestStop,
		failed: false
	};
	attachListeners(app);
	return {
		start: () => start(app),
		stop: () => shutdown(app, false),
		crash: (source, error) => {
			deps.reporter.report(source, error);
			return shutdown(app, true);
		}
	};
}
