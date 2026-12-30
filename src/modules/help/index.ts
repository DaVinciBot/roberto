/* Le module d'aide : il explique les commandes de tous les modules, sans les connaître. */

import type { CommandDefinition, ModuleDefinition } from '../../discord/definitions.js';
import { createHelpCommand } from './commands/help.js';
import fr from './locales/fr.json' with { type: 'json' };

declare module '../../core/i18n.js' {
	interface LocaleResources {
		help: typeof fr;
	}
}

/** `commands` n'est lu qu'à l'appel de `/help` : la liste peut contenir `/help` lui-même. */
export function createHelpModule(commands: () => readonly CommandDefinition[]): ModuleDefinition {
	return {
		name: 'help',
		locales: { fr },
		commands: [createHelpCommand(commands)],
		components: [],
		jobs: []
	};
}
