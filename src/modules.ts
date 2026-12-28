/*
 * Chargement et démarrage des modules. Un module n'est disponible qu'après un
 * `start` réussi ; sinon il reste arrêté jusqu'au prochain redémarrage.
 */

import type { Guild } from 'discord.js';
import { describeError, TransientError } from './core/errors.js';
import { createI18n, type I18n, type Translate } from './core/i18n.js';
import type { Logger } from './core/logger.js';
import type { ModuleDefinition, ModuleDeps } from './discord/definitions.js';

const START_TIMEOUT_MS = 30_000;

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

/**
 * @throws {TransientError} si `start` n'a pas fini à temps : sa fin ne compte plus,
 * et un échec tardif est seulement journalisé, l'alerte étant déjà partie.
 */
async function startInTime(module: ModuleDefinition, guild: Guild, logger: Logger): Promise<void> {
	if (!module.start) {
		return;
	}
	const started = module.start(guild);
	let timer: NodeJS.Timeout | undefined;
	const limit = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			started.catch((error: unknown) => {
				const context = { source: `module/${module.name}`, error: describeError(error) };
				logger.warn(context, 'module en échec après le délai de démarrage');
			});
			reject(new TransientError('module pas démarré à temps', 'StartTimeout'));
		}, START_TIMEOUT_MS);
	});
	try {
		await Promise.race([started, limit]);
	} finally {
		clearTimeout(timer);
	}
}

export function createModuleLifecycle(modules: readonly ModuleDefinition[], logger: Logger) {
	const available = new Set<string>();
	const isAvailable = (name: string): boolean => available.has(name);
	return {
		isAvailable,
		/** Les tâches de tous les modules ; celles d'un module arrêté ne font rien. */
		jobs: modules.flatMap((module) =>
			module.jobs.map((job) => ({
				name: job.name,
				everyMs: job.everyMs,
				run: (now: Date) => (isAvailable(module.name) ? job.run(now) : Promise.resolve())
			}))
		),
		/** Rejette si le module ne démarre pas. */
		async start(module: ModuleDefinition, guild: Guild): Promise<void> {
			await startInTime(module, guild, logger);
			available.add(module.name);
		},
		/** Arrête aussi un module pas démarré à temps : il peut encore travailler. */
		async stop(): Promise<void> {
			await Promise.all(modules.map(async (module) => module.stop?.()));
		}
	};
}
