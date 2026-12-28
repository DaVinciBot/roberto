import type { PermissionName } from '../../src/core/permissions.js';
import type {
	ComponentDefinition,
	JobDefinition,
	ModuleDefinition,
	SlashCommandDefinition
} from '../../src/discord/definitions.js';

/** Définitions minimales, valides, à compléter dans chaque test. */
export const command: SlashCommandDefinition = {
	kind: 'slash',
	name: 'clear',
	description: 'Supprime des messages',
	descriptionKey: 'core:error.unavailable',
	access: { anyOf: ['bureau'] },
	botPermissions: {},
	intents: {},
	execute: () => Promise.resolve()
};

export const component: ComponentDefinition = {
	kind: 'button',
	action: 'confirm',
	description: 'Confirme la suppression',
	access: { anyOf: ['bureau'] },
	botPermissions: {},
	intents: {},
	execute: () => Promise.resolve()
};

export const job: JobDefinition = {
	name: 'purge',
	description: 'Purge les messages anciens',
	everyMs: 60_000,
	botPermissions: {},
	intents: {},
	run: () => Promise.resolve()
};

export function moduleOf(parts: Partial<ModuleDefinition>): ModuleDefinition {
	return {
		name: 'menage',
		locales: { fr: {} },
		commands: [],
		components: [],
		jobs: [],
		...parts
	};
}

export function moduleWith(...names: PermissionName[]): ModuleDefinition {
	const botPermissions = Object.fromEntries(names.map((name) => [name, `Besoin de ${name}`]));
	return moduleOf({ commands: [{ ...command, botPermissions }] });
}
