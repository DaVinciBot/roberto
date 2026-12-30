/* `/help` : la signature et le rôle de chaque commande, tirés de leurs déclarations. */

import { EmbedBuilder, MessageFlags, type ChatInputCommandInteraction } from 'discord.js';
import {
	defineCommand,
	type CommandDefinition,
	type InteractionContext
} from '../../../discord/definitions.js';
import { explain } from '../explain.js';
import { paginate } from '../paginate.js';

async function execute(
	commands: readonly CommandDefinition[],
	interaction: ChatInputCommandInteraction,
	{ t }: InteractionContext
): Promise<void> {
	const blocks = commands.flatMap((command) => explain(command, t));
	// Un encadré par message : Discord limite aussi le total des encadrés d'un message.
	const messages = paginate([t('help:legend'), ...blocks]).map((text, index) => {
		const embed = new EmbedBuilder().setDescription(text);
		return {
			embeds: [index === 0 ? embed.setTitle(t('help:title')) : embed],
			flags: MessageFlags.Ephemeral,
			allowedMentions: { parse: [] }
		} as const;
	});
	for (const message of messages) {
		await (interaction.replied ? interaction.followUp(message) : interaction.reply(message));
	}
}

export function createHelpCommand(commands: () => readonly CommandDefinition[]): CommandDefinition {
	return defineCommand({
		kind: 'slash',
		name: 'help',
		description: 'Explique chaque commande',
		descriptionKey: 'help:description',
		access: { anyOf: ['bureau'] },
		botPermissions: {},
		intents: {},
		execute: (interaction, ctx) => execute(commands(), interaction, ctx)
	});
}
