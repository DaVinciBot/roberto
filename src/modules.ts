/*
 * Chargement et démarrage des modules. Un module n'est disponible qu'après un
 * `start` réussi. Après une panne passagère ou un démarrage trop long, il est réessayé
 * jusqu'à réussir ; après toute autre erreur, il reste arrêté jusqu'au prochain redémarrage.
 */

import type { Guild } from 'discord.js';
import { describeError, TransientError } from './core/errors.js';
import { createI18n, type I18n, type Translate } from './core/i18n.js';
import type { Logger } from './core/logger.js';
import type { ModuleDefinition, ModuleDeps } from './discord/definitions.js';

const START_TIMEOUT_MS = 30_000;
/** Entre deux essais : une minute, puis le double, 15 minutes au plus. */
const FIRST_RETRY_MS = 60_000;
const MAX_RETRY_MS = 15 * 60_000;

/**
 * Construit les modules puis leurs textes, tirés de leurs définitions. Le `t`
 * qu'ils reçoivent ne les cherche qu'à l'appel : il ne sert pas pendant `build`.
 */
export function loadModules(
	build: (deps: ModuleDeps) => ModuleDefinition[],
	deps: Omit<ModuleDeps, 't'>
): { modules: ModuleDefinition[]; i18n: I18n } {
	const t: Translate = (key, vars) => i18n.public(key, vars);
	const modules = build({ ...deps, t });
	const i18n = createI18n(Object.fromEntries(modules.map(({ name, locales }) => [name, locales])));
	return { modules, i18n };
}

interface LifecycleDeps {
	readonly logger: Logger;
	/** Un module cesse de marcher : une fois par panne passagère, pas une fois par essai. */
	readonly onFailure: (module: string, error: unknown) => void;
}

/** L'échec d'un essai, ou rien s'il a réussi. */
type Outcome = { readonly error: unknown } | undefined;

const sourceOf = (module: ModuleDefinition): string => `module/${module.name}`;

/** Attend au plus ce délai : au-delà, l'essai continue mais ne retient plus le démarrage. */
async function inTime(attempt: Promise<Outcome>): Promise<Outcome> {
	let timer: NodeJS.Timeout | undefined;
	const limit = new Promise<Outcome>((resolve) => {
		timer = setTimeout(() => {
			resolve({ error: new TransientError('module pas démarré à temps', 'StartTimeout') });
		}, START_TIMEOUT_MS);
	});
	try {
		return await Promise.race([attempt, limit]);
	} finally {
		clearTimeout(timer);
	}
}

/** Une attente que l'arrêt coupe aussitôt. */
function createPause() {
	let stop: () => void = () => undefined;
	const stopped = new Promise<void>((resolve) => {
		stop = resolve;
	});
	async function pause(delayMs: number): Promise<void> {
		let timer: NodeJS.Timeout | undefined;
		const delay = new Promise<void>((resolve) => {
			timer = setTimeout(resolve, delayMs);
		});
		await Promise.race([delay, stopped]);
		clearTimeout(timer);
	}
	return { pause, stop };
}

/** Démarre les modules, et reprend ceux qu'une panne passagère a empêchés de démarrer. */
function createStarter(available: Set<string>, { logger, onFailure }: LifecycleDeps) {
	const { pause, stop } = createPause();
	let stopped = false;

	/** Un démarrage qui aboutit pendant l'arrêt ne compte plus. */
	function markAvailable(name: string): void {
		if (!stopped) {
			available.add(name);
		}
	}

	async function attempt(module: ModuleDefinition, guild: Guild): Promise<Outcome> {
		if (stopped) {
			return undefined;
		}
		try {
			await module.start?.(guild);
		} catch (error) {
			return { error };
		}
		markAvailable(module.name);
		return undefined;
	}

	/** Un essai à la fois : le suivant attend la fin de celui en cours, même très en retard. */
	async function retry(
		module: ModuleDefinition,
		guild: Guild,
		running: Promise<Outcome>
	): Promise<void> {
		const source = sourceOf(module);
		let failed = await running;
		for (let delayMs = FIRST_RETRY_MS; failed && !stopped; delayMs *= 2) {
			const { error } = failed;
			// Réessayer n'y changerait rien : à corriger, puis à redémarrer.
			if (!(error instanceof TransientError)) {
				onFailure(module.name, error);
				return;
			}
			const wait = Math.min(delayMs, MAX_RETRY_MS);
			const context = { source, delayMs: wait, error: describeError(error) };
			logger.warn(context, 'module pas démarré : nouvel essai prévu');
			await pause(wait);
			failed = await attempt(module, guild);
		}
		if (!stopped) {
			logger.info({ source }, 'module démarré après un échec');
		}
	}

	return {
		async start(module: ModuleDefinition, guild: Guild): Promise<void> {
			const first = attempt(module, guild);
			const failed = await inTime(first);
			if (failed) {
				onFailure(module.name, failed.error);
				if (failed.error instanceof TransientError) {
					void retry(module, guild, first);
				}
			}
		},
		stop(): void {
			stopped = true;
			stop();
		}
	};
}

export function createModuleLifecycle(modules: readonly ModuleDefinition[], deps: LifecycleDeps) {
	const available = new Set<string>();
	const isAvailable = (name: string): boolean => available.has(name);
	const starter = createStarter(available, deps);
	return {
		isAvailable,
		/** Les tâches de tous les modules ; celles d'un module indisponible ne font rien. */
		jobs: modules.flatMap((module) =>
			module.jobs.map((job) => ({
				name: job.name,
				everyMs: job.everyMs,
				run: (now: Date) => (isAvailable(module.name) ? job.run(now) : Promise.resolve())
			}))
		),
		/** Ne rejette jamais. Finit avec le premier essai ; les suivants se font en fond. */
		start: (module: ModuleDefinition, guild: Guild): Promise<void> => starter.start(module, guild),
		/**
		 * Plus aucun essai ne commence. Arrête aussi un module indisponible, qui peut encore
		 * travailler, et attend tous les arrêts.
		 *
		 * @throws la première erreur, une fois tous les modules arrêtés.
		 */
		async stop(): Promise<void> {
			starter.stop();
			const results = await Promise.allSettled(modules.map(async (module) => module.stop?.()));
			const failures = modules.flatMap((module, index) => {
				const result = results[index];
				return result?.status === 'rejected' ? [{ module, error: result.reason as unknown }] : [];
			});
			for (const { module, error } of failures) {
				const context = { source: sourceOf(module), error: describeError(error) };
				deps.logger.error(context, 'module mal arrêté');
			}
			const [first] = failures;
			if (first) {
				throw first.error;
			}
		}
	};
}
