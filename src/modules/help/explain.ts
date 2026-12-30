/* L'explication d'une commande, lue dans ce qui est déclaré à Discord : rien à tenir à jour. */

import {
	ApplicationCommandOptionType,
	SlashCommandBuilder,
	type APIApplicationCommandOption,
	type APIApplicationCommandSubcommandGroupOption,
	type APIApplicationCommandSubcommandOption
} from 'discord.js';
import type { Translate } from '../../core/i18n.js';
import type { CommandDefinition } from '../../discord/definitions.js';

type Nested = APIApplicationCommandSubcommandOption | APIApplicationCommandSubcommandGroupOption;

const isNested = (option: APIApplicationCommandOption): option is Nested =>
	option.type === ApplicationCommandOptionType.Subcommand ||
	option.type === ApplicationCommandOptionType.SubcommandGroup;

interface Usage {
	/** La commande et ses sous-commandes, comme on les tape. */
	readonly path: string;
	readonly description: string;
	readonly options: readonly APIApplicationCommandOption[];
}

/** Un bloc par sous-commande : Discord ne lance pas une commande qui en a. */
function blocks({ path, description, options }: Usage, t: Translate): string[] {
	const nested = options.filter(isNested);
	if (nested.length > 0) {
		return nested.flatMap((sub) =>
			blocks(
				{
					path: `${path} ${sub.name}`,
					description: sub.description,
					options: sub.options ?? []
				},
				t
			)
		);
	}
	const names = options.map(({ name, required }) => (required ? `<${name}>` : `[${name}]`));
	return [
		[
			`**\`${[path, ...names].join(' ')}\`**`,
			description,
			...options.map((option) =>
				t('help:option', { name: option.name, description: option.description })
			)
		].join('\n')
	];
}

/** Un bloc de texte par façon de lancer la commande. */
export function explain(command: CommandDefinition, t: Translate): string[] {
	const description = t(command.descriptionKey);
	if (command.kind === 'message') {
		return [`**${t('help:message', { name: command.name })}**\n${description}`];
	}
	const builder = new SlashCommandBuilder().setName(command.name).setDescription(description);
	command.build?.(builder, t);
	const { options = [] } = builder.toJSON();
	return blocks({ path: `/${command.name}`, description, options }, t);
}
