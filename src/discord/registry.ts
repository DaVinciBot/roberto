/*
 * Définitions des modules, indexées par sorte et par nom. Des `Map` : un nom venu
 * de l'extérieur ne doit jamais désigner une propriété d'objet.
 */

import { ConfigError } from '../core/errors.js';
import type {
	ButtonDefinition,
	CommandDefinition,
	ComponentDefinition,
	MenuDefinition,
	MessageCommandDefinition,
	ModalDefinition,
	ModuleDefinition,
	SlashCommandDefinition
} from './definitions.js';

export interface Registered<Definition> {
	readonly module: string;
	readonly definition: Definition;
}

/** Commandes indexées par leur nom, composants par `<module>:<action>`. */
export interface Registry {
	readonly slash: Map<string, Registered<SlashCommandDefinition>>;
	readonly message: Map<string, Registered<MessageCommandDefinition>>;
	readonly button: Map<string, Registered<ButtonDefinition>>;
	readonly menu: Map<string, Registered<MenuDefinition>>;
	readonly modal: Map<string, Registered<ModalDefinition>>;
}

function requireName(name: string, subject: string): void {
	if (name.trim() === '') {
		throw new ConfigError(`${subject} : nom vide`);
	}
}

function add<Definition>(
	map: Map<string, Registered<Definition>>,
	key: string,
	entry: Registered<Definition>
): void {
	if (map.has(key)) {
		throw new ConfigError(`${entry.module} : ${key} est déclaré deux fois`);
	}
	map.set(key, entry);
}

/** Discord sépare les noms des commandes slash et des commandes de message. */
function addCommand(registry: Registry, module: string, definition: CommandDefinition): void {
	requireName(definition.name, `${module} : commande`);
	if (definition.kind === 'slash') {
		add(registry.slash, definition.name, { module, definition });
	} else {
		add(registry.message, definition.name, { module, definition });
	}
}

function addComponent(registry: Registry, module: string, definition: ComponentDefinition): void {
	requireName(definition.action, `${module} : composant`);
	const key = `${module}:${definition.action}`;
	switch (definition.kind) {
		case 'button':
			add(registry.button, key, { module, definition });
			break;
		case 'menu':
			add(registry.menu, key, { module, definition });
			break;
		case 'modal':
			add(registry.modal, key, { module, definition });
			break;
	}
}

/**
 * @throws {ConfigError} si un module, une commande ou une action est en double ou
 * sans nom, ou si un nom de module contient `:`.
 */
export function createRegistry(modules: readonly ModuleDefinition[]): Registry {
	const registry: Registry = {
		slash: new Map(),
		message: new Map(),
		button: new Map(),
		menu: new Map(),
		modal: new Map()
	};
	const names = new Set<string>();
	for (const module of modules) {
		requireName(module.name, 'module');
		if (module.name.includes(':')) {
			throw new ConfigError(`${module.name} : « : » est interdit dans un nom de module`);
		}
		if (names.has(module.name)) {
			throw new ConfigError(`${module.name} : module déclaré deux fois`);
		}
		names.add(module.name);
		for (const command of module.commands) {
			addCommand(registry, module.name, command);
		}
		for (const component of module.components) {
			addComponent(registry, module.name, component);
		}
	}
	return registry;
}
