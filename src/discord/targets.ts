/* Retrouve la définition visée par une interaction, par son nom et sa sorte. */

import type { Interaction } from 'discord.js';
import type { AccessRule, PermissionReasons } from '../core/permissions.js';
import type { InteractionContext } from './definitions.js';
import type { Registered, Registry } from './registry.js';

export interface Target {
	readonly module: string;
	/** `<module>/<nom>`, pour les journaux et les alertes. */
	readonly source: string;
	/** Ce que le journal de la fonction dit d'elle. */
	readonly ids: { command: string } | { action: string };
	readonly access: AccessRule;
	readonly botPermissions: PermissionReasons;
	run(ctx: InteractionContext): Promise<void>;
}

interface Guarded {
	readonly access: AccessRule;
	readonly botPermissions: PermissionReasons;
}

function commandTarget<Definition extends Guarded & { name: string }>(
	entry: Registered<Definition> | undefined,
	run: (definition: Definition, ctx: InteractionContext) => Promise<void>
): Target | undefined {
	if (!entry) {
		return undefined;
	}
	const { module, definition } = entry;
	const { name, access, botPermissions } = definition;
	return {
		module,
		source: `${module}/${name}`,
		ids: { command: name },
		access,
		botPermissions,
		run: (ctx) => run(definition, ctx)
	};
}

/** L'argument peut être vide ou contenir `:`, mais son séparateur est obligatoire. */
function componentTarget<Definition extends Guarded & { action: string }>(
	entries: Map<string, Registered<Definition>>,
	customId: string,
	run: (definition: Definition, argument: string, ctx: InteractionContext) => Promise<void>
): Target | undefined {
	const [module, action, ...rest] = customId.split(':');
	const entry = entries.get(`${module ?? ''}:${action ?? ''}`);
	if (!entry || rest.length === 0) {
		return undefined;
	}
	const { definition } = entry;
	return {
		module: entry.module,
		source: `${entry.module}/${definition.action}`,
		ids: { action: definition.action },
		access: definition.access,
		botPermissions: definition.botPermissions,
		run: (ctx) => run(definition, rest.join(':'), ctx)
	};
}

export function findTarget(registry: Registry, interaction: Interaction): Target | undefined {
	if (interaction.isChatInputCommand()) {
		return commandTarget(registry.slash.get(interaction.commandName), (definition, ctx) =>
			definition.execute(interaction, ctx)
		);
	}
	if (interaction.isMessageContextMenuCommand()) {
		return commandTarget(registry.message.get(interaction.commandName), (definition, ctx) =>
			definition.execute(interaction, ctx)
		);
	}
	if (interaction.isButton()) {
		return componentTarget(registry.button, interaction.customId, (definition, argument, ctx) =>
			definition.execute(interaction, argument, ctx)
		);
	}
	if (interaction.isAnySelectMenu()) {
		return componentTarget(registry.menu, interaction.customId, (definition, argument, ctx) =>
			definition.execute(interaction, argument, ctx)
		);
	}
	if (interaction.isModalSubmit()) {
		return componentTarget(registry.modal, interaction.customId, (definition, argument, ctx) =>
			definition.execute(interaction, argument, ctx)
		);
	}
	return undefined;
}
