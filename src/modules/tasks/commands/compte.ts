/* `/compte associer` et `/compte retirer` : relier les comptes Discord et Notion. */

import {
	escapeMarkdown,
	MessageFlags,
	userMention,
	type AutocompleteInteraction,
	type ChatInputCommandInteraction,
	type SlashCommandBuilder
} from 'discord.js';
import type { Translate } from '../../../core/i18n.js';
import { isAllowed, memberRoleIds } from '../../../discord/access.js';
import {
	defineCommand,
	type CommandDefinition,
	type InteractionContext
} from '../../../discord/definitions.js';
import { replyPrivately } from '../../../discord/replies.js';
import type { Accounts } from '../accounts.js';
import type { TaskCache } from '../cache.js';

/** Limites de Discord pour les propositions. */
const MAX_CHOICES = 25;
const MAX_CHOICE_NAME = 100;

interface CompteDeps {
	readonly accounts: Accounts;
	readonly cache: Pick<TaskCache, 'members'>;
	readonly bureauRoleId: string;
}

/** Un nom écrit par quelqu'un d'autre ne doit rien mettre en forme. */
const escaped = (name: string): string =>
	escapeMarkdown(name, {
		heading: true,
		bulletedList: true,
		numberedList: true,
		maskedLink: true
	});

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
				.setName('associer')
				.setDescription(t('tasks:compte.associer.description'))
				.addUserOption((option) =>
					option.setName('membre').setDescription(t('tasks:compte.member')).setRequired(true)
				)
				.addStringOption((option) =>
					option
						.setName('notion')
						.setDescription(t('tasks:compte.notion'))
						.setRequired(true)
						.setAutocomplete(true)
				)
		)
		.addSubcommand((sub) =>
			sub
				.setName('retirer')
				.setDescription(t('tasks:compte.retirer.description'))
				.addUserOption((option) =>
					option.setName('membre').setDescription(t('tasks:compte.member')).setRequired(true)
				)
		);
}

/** Le nom Notion d'un compte, échappé. */
function notionName({ cache }: CompteDeps, notionId: string, t: Translate): string {
	const member = cache.members().find(({ id }) => id === notionId);
	return member ? escaped(member.name) : t('tasks:compte.unknownName');
}

/** Dit quel côté est déjà pris, quand la mémoire le sait. */
function takenReply(
	deps: CompteDeps,
	wanted: { discordId: string; notionId: string; member: string },
	t: Translate
): string {
	const { discordId, notionId, member } = wanted;
	const current = deps.accounts.notionIdOf(discordId);
	const owner = deps.accounts.discordIdOf(notionId);
	const notion = notionName(deps, notionId, t);
	if (current === notionId) {
		return t('tasks:compte.associer.same', { member, notion });
	}
	const other = owner === undefined ? undefined : userMention(owner);
	if (current === undefined) {
		return other === undefined
			? t('tasks:compte.associer.taken', { member })
			: t('tasks:compte.associer.notionTaken', { notion, other });
	}
	const vars = { member, current: notionName(deps, current, t) };
	return other === undefined
		? t('tasks:compte.associer.memberTaken', vars)
		: t('tasks:compte.associer.bothTaken', { ...vars, notion, other });
}

async function associate(
	deps: CompteDeps,
	interaction: ChatInputCommandInteraction,
	t: Translate
): Promise<string> {
	const user = interaction.options.getUser('membre', true);
	// La mention montre le nom sur le serveur, sans prévenir : aucune n'est autorisée.
	const member = userMention(user.id);
	if (user.bot) {
		return t('tasks:compte.associer.bot');
	}
	// Le membre résolu par Discord porte ses rôles : aucune liste des membres n'est lue.
	const roles = memberRoleIds(interaction.options.getMember('membre'));
	if (!isAllowed(roles, { anyOf: ['bureau'] }, { bureau: deps.bureauRoleId })) {
		return t('tasks:compte.associer.notBureau', { member });
	}
	const notionId = interaction.options.getString('notion', true);
	if (!deps.cache.members().some(({ id }) => id === notionId)) {
		return t('tasks:compte.associer.unknownNotion');
	}
	const account = { discordId: user.id, notionId };
	const outcome = await deps.accounts.link(interaction.user.id, account);
	return outcome === 'linked'
		? t('tasks:compte.associer.done', { member, notion: notionName(deps, notionId, t) })
		: takenReply(deps, { ...account, member }, t);
}

/** Vaut aussi pour qui a quitté le serveur ou perdu le rôle. */
async function dissociate(
	deps: CompteDeps,
	interaction: ChatInputCommandInteraction,
	t: Translate
): Promise<string> {
	const user = interaction.options.getUser('membre', true);
	const removed = await deps.accounts.unlink(interaction.user.id, user.id);
	const key = removed ? 'tasks:compte.retirer.done' : 'tasks:compte.retirer.none';
	return t(key, { member: userMention(user.id) });
}

async function execute(
	deps: CompteDeps,
	interaction: ChatInputCommandInteraction,
	{ t }: InteractionContext
): Promise<void> {
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	const run = interaction.options.getSubcommand() === 'associer' ? associate : dissociate;
	await replyPrivately(interaction, await run(deps, interaction, t));
}

/** Les comptes Notion libres, depuis la mémoire : aucun appel réseau. */
async function autocomplete(deps: CompteDeps, interaction: AutocompleteInteraction): Promise<void> {
	const typed = folded(interaction.options.getFocused());
	const choices = deps.cache
		.members()
		.filter(({ id, name }) => !deps.accounts.discordIdOf(id) && folded(name).includes(typed))
		.sort((one, other) => one.name.localeCompare(other.name, 'fr'))
		.slice(0, MAX_CHOICES)
		.map(({ id, name }) => ({ name: choiceName(name) || id, value: id }));
	await interaction.respond(choices);
}

export function createCompteCommand(deps: CompteDeps): CommandDefinition {
	return defineCommand({
		kind: 'slash',
		name: 'compte',
		description: 'Associe les comptes Discord et Notion des membres du bureau',
		descriptionKey: 'tasks:compte.description',
		access: { anyOf: ['bureau'] },
		botPermissions: {},
		intents: { Guilds: 'Lire les rôles du membre à associer.' },
		build,
		execute: (interaction, ctx) => execute(deps, interaction, ctx),
		autocomplete: (interaction) => autocomplete(deps, interaction)
	});
}
