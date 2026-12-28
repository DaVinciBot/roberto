/*
 * Chargement et démarrage des modules. Un module n'est disponible qu'après un
 * `start` réussi ; sinon il reste arrêté jusqu'au prochain redémarrage.
 */

import type { Guild } from 'discord.js';
import { TransientError } from './core/errors.js';
import { createI18n, type I18n, type Translate } from './core/i18n.js';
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

/** @throws {TransientError} si `start` n'a pas fini à temps : sa fin ne compte plus. */
async function startInTime(module: ModuleDefinition, guild: Guild): Promise<void> {
	if (!module.start) {
		return;
	}
	let timer: NodeJS.Timeout | undefined;
	const limit = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			reject(new TransientError('module pas démarré à temps', 'StartTimeout'));
		}, START_TIMEOUT_MS);
	});
	try {
		await Promise.race([module.start(guild), limit]);
	} finally {
		clearTimeout(timer);
	}
}

export function createModuleLifecycle(modules: readonly ModuleDefinition[]) {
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
			await startInTime(module, guild);
			available.add(module.name);
		}
	};
}
