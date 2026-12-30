/*
 * « Créer une tâche » sur un message : un formulaire prérempli. Du message, seuls la
 * première ligne et le lien sont repris.
 */

import { messageLink, type Message, type MessageContextMenuCommandInteraction } from 'discord.js';
import {
	defineCommand,
	type CommandDefinition,
	type InteractionContext
} from '../../../discord/definitions.js';
import { knownPoles, openForm, type CreationDeps } from '../creation.js';
import { clip, LIMITS } from '../drafts.js';

/** La première ligne qui a du texte. Sans salon en cache, `cleanContent` est absent. */
function titleOf(message: Message): string {
	const text = (message.cleanContent as string | null) ?? message.content;
	const line = text.split('\n').find((part) => part.trim() !== '') ?? '';
	return clip(line.trim(), LIMITS.title);
}

async function execute(
	deps: CreationDeps,
	interaction: MessageContextMenuCommandInteraction,
	{ t }: InteractionContext
): Promise<void> {
	const message = interaction.targetMessage;
	const { channelId, guildId } = interaction;
	await openForm(
		deps,
		interaction,
		{
			title: titleOf(message),
			assigneeDiscordIds: [],
			dueText: '',
			poleIds: knownPoles(deps, deps.boards.poleOfChannel(channelId)),
			// Bâti ici : le message reçu ne dit pas son serveur quand son salon est inconnu.
			...(guildId !== null && { sourceUrl: messageLink(channelId, message.id, guildId) })
		},
		t
	);
}

export function createFromMessageCommand(deps: CreationDeps): CommandDefinition {
	return defineCommand({
		kind: 'message',
		name: 'Créer une tâche',
		description: "Crée une tâche à partir d'un message",
		descriptionKey: 'tasks:message.description',
		access: { anyOf: ['bureau'] },
		botPermissions: {},
		intents: { Guilds: 'Remplacer les mentions du titre par les noms des salons et des rôles.' },
		execute: (interaction, ctx) => execute(deps, interaction, ctx)
	});
}
