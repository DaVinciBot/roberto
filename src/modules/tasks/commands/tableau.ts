/* `/tableau installer` et `/tableau retirer` : les tableaux des pôles. */

import {
	channelMention,
	ChannelType,
	MessageFlags,
	type AutocompleteInteraction,
	type ChatInputCommandInteraction,
	type SlashCommandBuilder,
	type TextChannel
} from 'discord.js';
import type { Translate } from '../../../core/i18n.js';
import {
	defineCommand,
	type CommandDefinition,
	type InteractionContext
} from '../../../discord/definitions.js';
import { replyPrivately } from '../../../discord/replies.js';
import type { Boards, InstallResult } from '../boards.js';
import type { TaskCache } from '../cache.js';
import type { Named } from '../store.js';
import { escapeText } from '../views/board.js';

/** Limites de Discord pour les propositions. */
const MAX_CHOICES = 25;
const MAX_CHOICE_NAME = 100;

interface TableauDeps {
	readonly boards: Boards;
	readonly cache: Pick<TaskCache, 'poles'>;
	readonly allowedCategoryIds: readonly string[];
}

/** Sans casse ni accents. */
const folded = (text: string): string =>
	text
		.normalize('NFD')
		.replace(/\p{Diacritic}/gu, '')
		.toLowerCase();

/** Coupé à la limite de Discord, sans laisser la moitié d'un caractère. */
const choiceName = (name: string): string =>
	name.slice(0, MAX_CHOICE_NAME).replace(/[\uD800-\uDBFF]$/, '');

function build(builder: SlashCommandBuilder, t: Translate): void {
	builder
		.addSubcommand((sub) =>
			sub
				.setName('installer')
				.setDescription(t('tasks:tableau.installer'))
				.addStringOption((option) =>
					option
						.setName('pole')
						.setDescription(t('tasks:tableau.pole'))
						.setRequired(true)
						.setAutocomplete(true)
				)
				.addChannelOption((option) =>
					option
						.setName('salon')
						.setDescription(t('tasks:tableau.channel'))
						.addChannelTypes(ChannelType.GuildText)
				)
		)
		.addSubcommand((sub) =>
			sub
				.setName('retirer')
				.setDescription(t('tasks:tableau.retirer'))
				.addStringOption((option) =>
					option
						.setName('pole')
						.setDescription(t('tasks:tableau.pole'))
						.setRequired(true)
						.setAutocomplete(true)
				)
		);
}

function poleName({ cache }: TableauDeps, poleId: string | undefined, t: Translate): string {
	const pole = cache.poles().find(({ id }) => id === poleId);
	return pole ? escapeText(pole.name) : t('tasks:board.unknownName');
}

function isTextChannel(channel: unknown): channel is TextChannel {
	return (
		typeof channel === 'object' &&
		channel !== null &&
		'type' in channel &&
		channel.type === ChannelType.GuildText &&
		'permissionsFor' in channel
	);
}

function installReply(
	deps: TableauDeps,
	outcome: InstallResult,
	{ channel, poleId }: { channel: TextChannel; poleId: string },
	t: Translate
): string {
	const vars = { channel: channelMention(channel.id), pole: poleName(deps, poleId, t) };
	if (typeof outcome === 'object') {
		const permissions = outcome.missing
			.map((name) => t('core:error.quotedPermission', { permission: t(`core:permission.${name}`) }))
			.join(', ');
		return t('tasks:tableau.missing', { ...vars, permissions });
	}
	switch (outcome) {
		case 'installed':
			return t('tasks:tableau.installed', vars);
		case 'categoryNotAllowed': {
			const categories = deps.allowedCategoryIds.map(channelMention).join(', ');
			return t('tasks:tableau.category', { ...vars, categories });
		}
		case 'hiddenFromBureau':
			return t('tasks:tableau.hidden', vars);
		case 'channelTaken': {
			const owner = deps.boards.poleOfChannel(channel.id);
			return t('tasks:tableau.taken', { ...vars, pole: poleName(deps, owner, t) });
		}
	}
}

async function install(
	deps: TableauDeps,
	interaction: ChatInputCommandInteraction,
	t: Translate
): Promise<string> {
	const poleId = interaction.options.getString('pole', true);
	if (!deps.cache.poles().some(({ id }) => id === poleId)) {
		return t('tasks:tableau.unknownPole');
	}
	const channel: unknown = interaction.options.getChannel('salon') ?? interaction.channel;
	if (!isTextChannel(channel)) {
		return t('tasks:tableau.notText');
	}
	const outcome = await deps.boards.install(interaction.user.id, poleId, channel);
	return installReply(deps, outcome, { channel, poleId }, t);
}

async function uninstall(
	deps: TableauDeps,
	interaction: ChatInputCommandInteraction,
	t: Translate
): Promise<string> {
	const poleId = interaction.options.getString('pole', true);
	// Un pôle disparu de Notion garde son tableau : il doit pouvoir être retiré.
	const known =
		deps.cache.poles().some(({ id }) => id === poleId) ||
		deps.boards.channelOfPole(poleId) !== undefined;
	if (!known) {
		return t('tasks:tableau.unknownPole');
	}
	const removed = await deps.boards.remove(interaction.user.id, poleId);
	const key = removed ? 'tasks:tableau.removed' : 'tasks:tableau.none';
	return t(key, { pole: poleName(deps, poleId, t) });
}

async function execute(
	deps: TableauDeps,
	interaction: ChatInputCommandInteraction,
	{ t }: InteractionContext
): Promise<void> {
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	const run = interaction.options.getSubcommand() === 'installer' ? install : uninstall;
	await replyPrivately(interaction, await run(deps, interaction, t));
}

/** Les pôles depuis la mémoire ; pour retirer, ceux qui ont un tableau. */
async function autocomplete(deps: TableauDeps, interaction: AutocompleteInteraction) {
	const typed = folded(interaction.options.getFocused());
	const all = interaction.options.getSubcommand() === 'installer';
	const offered = (pole: Named): boolean =>
		(all || deps.boards.channelOfPole(pole.id) !== undefined) && folded(pole.name).includes(typed);
	const choices = deps.cache
		.poles()
		.filter(offered)
		.sort((one, other) => one.name.localeCompare(other.name, 'fr'))
		.slice(0, MAX_CHOICES)
		.map(({ id, name }) => ({ name: choiceName(name) || id, value: id }));
	await interaction.respond(choices);
}

export function createTableauCommand(deps: TableauDeps): CommandDefinition {
	return defineCommand({
		kind: 'slash',
		name: 'tableau',
		description: 'Installe et retire les tableaux de tâches des pôles',
		descriptionKey: 'tasks:tableau.description',
		access: { anyOf: ['bureau'] },
		// Le routeur les exigerait dans le salon de la commande, alors qu'elles servent dans
		// celui du tableau : la commande les contrôle elle-même, et la tâche « tableaux » les
		// déclare.
		botPermissions: {},
		intents: { Guilds: 'Lire la catégorie du salon et les droits du bureau et du bot.' },
		build,
		execute: (interaction, ctx) => execute(deps, interaction, ctx),
		autocomplete: (interaction) => autocomplete(deps, interaction)
	});
}
