/*
 * Enregistrement des commandes sur le serveur, jamais globalement. Rien n'est
 * envoyé quand Discord a déjà les mêmes : les créations y sont comptées.
 */

import {
	ApplicationCommandType,
	ContextMenuCommandBuilder,
	Locale,
	SlashCommandBuilder,
	type ApplicationCommand,
	type Guild,
	type RESTPostAPIApplicationCommandsJSONBody
} from 'discord.js';
import type { I18n, TranslationKey } from '../core/i18n.js';
import type { CommandDefinition, ModuleDefinition, SlashCommandDefinition } from './definitions.js';

/** Masquée à qui n'est pas administrateur, tant que le serveur ne l'ouvre pas à un rôle. */
const NOBODY = 0n;

/** Langues de Discord autres que le français pour lesquelles il y a des locales. */
const OTHER_LOCALES = [Locale.EnglishGB, Locale.EnglishUS] as const;

/** Les traductions identiques au français ne sont pas envoyées. */
function localizations(key: TranslationKey, i18n: I18n): Partial<Record<Locale, string>> {
	const french = i18n.public(key);
	return Object.fromEntries(
		OTHER_LOCALES.map((locale) => [locale, i18n.forLocale(locale)(key)] as const).filter(
			([, text]) => text !== french
		)
	);
}

function slashBuilder(command: SlashCommandDefinition, i18n: I18n): SlashCommandBuilder {
	const builder = new SlashCommandBuilder()
		.setName(command.name)
		.setDescription(i18n.public(command.descriptionKey))
		.setDefaultMemberPermissions(NOBODY);
	const translated = localizations(command.descriptionKey, i18n);
	if (Object.keys(translated).length > 0) {
		builder.setDescriptionLocalizations(translated);
	}
	command.build?.(builder, i18n.public);
	return builder;
}

function commandData(
	command: CommandDefinition,
	i18n: I18n
): RESTPostAPIApplicationCommandsJSONBody {
	const data =
		command.kind === 'slash'
			? slashBuilder(command, i18n).toJSON()
			: new ContextMenuCommandBuilder()
					.setName(command.name)
					.setType(ApplicationCommandType.Message)
					.setDefaultMemberPermissions(NOBODY)
					.toJSON();
	// Comme à l'envoi : les champs `undefined` disparaissent, sinon la comparaison
	// les prendrait pour des différences.
	return JSON.parse(JSON.stringify(data)) as typeof data;
}

function isSame(existing: ApplicationCommand, wanted: RESTPostAPIApplicationCommandsJSONBody) {
	const data = {
		...wanted,
		// Ne concernent que les commandes globales : ce que Discord en dit ici ne compte pas.
		integration_types: existing.integrationTypes ?? [],
		contexts: existing.contexts ?? []
	};
	// discord.js compare aussi la forme envoyée à l'API, que son type ne décrit pas.
	// `true` : l'ordre des options compte, c'est celui que voient les membres.
	return existing.equals(data as unknown as Parameters<ApplicationCommand['equals']>[0], true);
}

/** Remplace d'un seul envoi les commandes du serveur, si elles diffèrent des modules. */
export async function syncCommands(
	guild: Guild,
	modules: readonly ModuleDefinition[],
	i18n: I18n
): Promise<'unchanged' | 'updated'> {
	const wanted = modules
		.flatMap((module) => module.commands)
		.map((command) => commandData(command, i18n));
	// Sans `withLocalizations`, Discord ne renvoie pas les traductions à comparer.
	const existing = await guild.commands.fetch({ withLocalizations: true });
	const unchanged =
		wanted.length === existing.size &&
		wanted.every((data) =>
			existing.some(
				(command) =>
					command.type === data.type && command.name === data.name && isSame(command, data)
			)
		);
	if (unchanged) {
		return 'unchanged';
	}
	await guild.commands.set(wanted);
	return 'updated';
}
