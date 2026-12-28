/*
 * La création de tâches, atteinte par le vrai routeur : commande, message, bouton, formulaire
 * et menu. Les formulaires renvoyés et les messages sont de vrais objets de discord.js.
 */

import {
	Client,
	embedLength,
	Message,
	type ActionRowBuilder,
	type APIEmbed,
	type EmbedBuilder,
	type MessageActionRowComponentBuilder,
	type ModalBuilder
} from 'discord.js';
import { createI18n } from '../../src/core/i18n.js';
import { createRouter } from '../../src/discord/router.js';
import { captureLogger } from '../adapters/support.js';
import { createBoardsHarness, POLE, type HarnessOptions } from './boards.js';
import { BUREAU_ROLE_ID, fakeInteraction, GUILD_ID } from './discord.js';
import { settle } from './memoryStore.js';
import { submitModal, type Answers } from './modalSubmit.js';

export const ACTOR = '4000';
export const OTHER = '4001';
export const STRANGER = '4009';
/** Le salon du tableau de `POLE`, et un salon sans tableau. */
export const BOARD_CHANNEL = '9000';
export const PLAIN_CHANNEL = '9100';
/** Un salon à l'identifiant aussi long qu'un vrai, pour les mentions. */
export const NAMED_CHANNEL = '111111111111111111';
/** Un mercredi : « vendredi » désigne le 25 décembre. */
export const TODAY = new Date('2026-12-23T12:00:00Z');

export interface SlashOptions {
	readonly titre?: string;
	readonly assigne?: string;
	readonly echeance?: string;
	readonly priorite?: string;
	readonly pole?: string;
}

export interface Sent {
	readonly content: string;
	readonly allowedMentions: unknown;
	readonly components: readonly Component[];
	readonly embeds: readonly APIEmbed[];
}

export interface Component {
	readonly custom_id: string;
	readonly label?: string;
	readonly url?: string;
	readonly disabled?: boolean;
	readonly options?: readonly {
		readonly value: string;
		readonly label: string;
		readonly description?: string;
		readonly default?: boolean;
	}[];
}

interface Raw {
	readonly content?: string;
	readonly allowedMentions?: unknown;
	readonly components?: readonly ActionRowBuilder<MessageActionRowComponentBuilder>[];
	readonly embeds?: readonly EmbedBuilder[];
}

/** Ce que Discord refuse d'un message et que discord.js ne vérifie pas. */
function accepted({ content, components, embeds }: Sent, rows: readonly Component[][]): void {
	const ids = components.flatMap(({ custom_id }) => (custom_id ? [custom_id] : []));
	const problems = {
		'plus de 2000 caractères': content.length > 2000,
		'plus de 5 rangées': rows.length > 5,
		'rangée de plus de 5 composants': rows.some((row) => row.length > 5),
		'menu accompagné': rows.some((row) => row.length > 1 && row.some((one) => one.options)),
		'identifiant en double': new Set(ids).size !== ids.length,
		'identifiant de plus de 100 caractères': ids.some((id) => id.length > 100),
		'encadrés de plus de 6000 caractères':
			embeds.reduce((total, embed) => total + embedLength(embed), 0) > 6000
	};
	const found = Object.entries(problems).filter(([, failed]) => failed);
	if (found.length > 0) {
		throw new Error(`message refusé par Discord : ${found.map(([name]) => name).join(', ')}`);
	}
}

function read({ content = '', allowedMentions, components = [], embeds = [] }: Raw): Sent {
	const rows = components.map(
		(row) => (row.toJSON() as unknown as { components: Component[] }).components
	);
	const sent = {
		content,
		allowedMentions,
		components: rows.flat(),
		embeds: embeds.map((embed) => embed.toJSON())
	};
	accepted(sent, rows);
	return sent;
}

type Fake = ReturnType<typeof fakeInteraction>;

/** Le dernier message envoyé ou modifié. */
export function last(fake: Fake): Sent {
	const calls = [fake.reply, fake.followUp, fake.editReply, fake.update].flatMap((mock) =>
		mock.mock.calls.map((call, index) => ({
			message: call[0] as Raw,
			order: mock.mock.invocationCallOrder[index] ?? 0
		}))
	);
	const latest = calls.sort((one, other) => one.order - other.order).at(-1);
	if (!latest) {
		throw new Error('aucune réponse');
	}
	return read(latest.message);
}

export const idOf = (sent: Sent, prefix: string): string => {
	const found = sent.components.find(({ custom_id }) => custom_id.startsWith(prefix));
	if (!found) {
		throw new Error(`aucun composant ${prefix}`);
	}
	return found.custom_id;
};

export function shownModal(fake: Fake): ModalBuilder {
	const modal = fake.showModal.mock.calls[0]?.[0];
	if (!modal) {
		throw new Error('aucun formulaire');
	}
	return modal;
}

/** Les champs d'un formulaire et leur valeur préremplie. */
export function prefilled(modal: ModalBuilder): Record<string, unknown> {
	const { fields } = submitModal(modal);
	return Object.fromEntries(
		fields.fields.map((field, id) => [id, 'values' in field ? field.values : field.value])
	);
}

/** Un client qui ne connaît que le serveur et le salon « général », comme après `Guilds`. */
function cachedClient(): Client {
	const client = new Client({ intents: [] });
	const add = client.guilds as unknown as { _add(data: object): unknown };
	add._add({
		id: GUILD_ID,
		name: 'serveur',
		roles: [{ id: BUREAU_ROLE_ID, name: 'Bureau', permissions: '0', position: 1, color: 0 }],
		channels: [
			{ id: PLAIN_CHANNEL, type: 0, name: 'général', position: 0 },
			{ id: NAMED_CHANNEL, type: 0, name: 'annonces', position: 1 }
		]
	});
	return client;
}

export interface MessageData {
	readonly content: string;
	/** Un fil absent du cache n'a pas de `cleanContent`. */
	readonly channelId?: string;
}

/** Le message tel que discord.js le bâtit depuis l'interaction : sans `guild_id`. */
export function targetMessage({ content, channelId = PLAIN_CHANNEL }: MessageData): Message {
	const Built = Message as unknown as new (client: Client, data: object) => Message;
	return new Built(cachedClient(), {
		id: '123456789012345678',
		channel_id: channelId,
		type: 0,
		content,
		timestamp: TODAY.toISOString(),
		author: { id: OTHER, username: 'autrice', discriminator: '0', avatar: null },
		attachments: [],
		embeds: [],
		mentions: [],
		mention_roles: [],
		pinned: false,
		mention_everyone: false,
		tts: false,
		edited_timestamp: null
	});
}

function slashOptions(given: SlashOptions, focused?: { name: string; value: string }) {
	const names = ['titre', 'assigne', 'echeance', 'priorite', 'pole'];
	const option = (name: string): string | null => {
		if (!names.includes(name)) {
			throw new TypeError(`option inconnue : ${name}`);
		}
		return given[name as keyof SlashOptions] ?? null;
	};
	return {
		getString: (name: string, required?: boolean) => {
			const value = option(name);
			if (required && value === null) {
				throw new TypeError(`option absente : ${name}`);
			}
			return value;
		},
		getUser: (name: string) => {
			const id = option(name);
			return id === null ? null : { id };
		},
		getFocused: (full?: boolean) => (full ? focused : focused?.value)
	};
}

/** Un routeur sur le module du banc des tableaux, avec son propre journal. */
function routed(boards: ReturnType<typeof createBoardsHarness>) {
	const { logger, output } = captureLogger();
	const { module, alert } = boards;
	const route = createRouter(
		{ guildId: GUILD_ID, roles: { bureau: BUREAU_ROLE_ID } },
		{
			modules: [module],
			i18n: createI18n({ tasks: module.locales }),
			logger,
			alerter: { alert },
			isAvailable: () => true
		}
	);
	return { route, output: () => `${boards.output()}${output()}` };
}

export type CreateOptions = HarnessOptions & {
	/** Des comptes associés avant le démarrage, en plus d'`OTHER`. */
	readonly accounts?: readonly { readonly discordId: string; readonly notionId: string }[];
};

export async function createCreateHarness(options: CreateOptions = {}) {
	const boards = createBoardsHarness(options);
	boards.clock.now = TODAY;
	boards.store.directory.members.push({ id: 'notion-ada', name: 'Ada' });
	await boards.repository.accounts.link({ discordId: OTHER, notionId: 'notion-ada' });
	for (const account of options.accounts ?? []) {
		await boards.repository.accounts.link(account);
	}
	await boards.start();
	const channel = boards.add(BOARD_CHANNEL);
	await boards.run('installer', { channel, pole: POLE.id });
	const { route, output } = routed(boards);

	async function send(fake: Fake, channelId: string): Promise<Fake> {
		Object.assign(fake.interaction, { channelId });
		await route(fake.interaction);
		await settle();
		return fake;
	}

	const base = { appPermissions: [], userId: ACTOR } as const;

	const slash = (given: SlashOptions = {}, channelId = BOARD_CHANNEL) =>
		send(
			fakeInteraction({ ...base, commandName: 'tache', options: slashOptions(given) }),
			channelId
		);

	async function suggest(name: string, value: string) {
		const fake = fakeInteraction({
			...base,
			kind: 'autocomplete',
			commandName: 'tache',
			options: slashOptions({}, { name, value })
		});
		await send(fake, BOARD_CHANNEL);
		return fake.respond.mock.calls[0]?.[0] as { name: string; value: string }[];
	}

	const click = (customId: string, userId: string = ACTOR) =>
		send(fakeInteraction({ ...base, userId, kind: 'button', customId }), BOARD_CHANNEL);

	async function choose(customId: string, value: string) {
		const fake = fakeInteraction({ ...base, kind: 'menu', customId });
		Object.assign(fake.interaction, { values: [value] });
		return send(fake, BOARD_CHANNEL);
	}

	async function submit(modal: ModalBuilder, answers: Answers = {}) {
		const submitted = submitModal(modal, answers);
		const fake = fakeInteraction({ ...base, kind: 'modal', customId: submitted.customId });
		Object.assign(fake.interaction, { fields: submitted.fields });
		return send(fake, BOARD_CHANNEL);
	}

	async function onMessage(message: MessageData) {
		const fake = fakeInteraction({ ...base, kind: 'message', commandName: 'Créer une tâche' });
		const target = targetMessage(message);
		Object.assign(fake.interaction, { targetMessage: target });
		return send(fake, target.channelId);
	}

	/** Ce que Notion a reçu à chaque création. */
	const created = () =>
		boards.store.calls.filter(({ method }) => method === 'create').map(({ args }) => args[0]);

	return { ...boards, route, output, slash, suggest, click, choose, submit, onMessage, created };
}
