/*
 * Faux objets Discord, partagés par les tests. Seul ce fichier les convertit vers
 * les types de discord.js : ils ne portent que ce que le code testé lit.
 */

import {
	ApplicationCommand,
	Collection,
	MessageFlags,
	PermissionsBitField,
	Status,
	type ApplicationCommandDataResolvable,
	type Client,
	type Guild,
	type Interaction,
	type InteractionDeferReplyOptions,
	type InteractionReplyOptions,
	type TextChannel
} from 'discord.js';
import { EventEmitter } from 'node:events';
import { vi } from 'vitest';
import type { PermissionName } from '../../src/core/permissions.js';

export const GUILD_ID = '1000';
export const BUREAU_ROLE_ID = '2000';

export type FakeKind = 'slash' | 'message' | 'user' | 'autocomplete' | 'button' | 'menu' | 'modal';

export interface FakeInteractionOptions {
	readonly kind?: FakeKind;
	/** `null` pour un message privé. */
	readonly guildId?: string | null;
	readonly roleIds?: readonly string[];
	readonly userId?: string;
	readonly locale?: string;
	readonly appPermissions?: readonly PermissionName[];
	readonly commandName?: string;
	readonly customId?: string;
	/** Remplace le membre, par exemple par la forme brute de l'API. */
	readonly member?: unknown;
	readonly options?: unknown;
}

/** Erreur à la manière de Discord : un code, et un message à ne jamais recopier. */
function discordError(code: number): Error {
	return Object.assign(new Error("Erreur de l'API Discord"), { name: 'DiscordAPIError', code });
}

/** Ce que les membres voient d'une réponse. */
export interface SentMessage {
	readonly content: string | undefined;
	readonly private: boolean;
}

/** Réponses d'une interaction : comme Discord, elle ne se prend en charge qu'une fois. */
function fakeResponses() {
	const state = {
		replied: false,
		deferred: false,
		responded: false,
		ephemeral: null as boolean | null
	};
	const sent: SentMessage[] = [];
	/** Visibilité de l'attente affichée par `deferReply`, tant que rien ne l'a remplacée. */
	let placeholder: { private: boolean } | undefined;
	const acknowledge = (change: Partial<typeof state>): Promise<void> => {
		if (state.replied || state.deferred || state.responded) {
			return Promise.reject(discordError(40060));
		}
		Object.assign(state, change);
		return Promise.resolve();
	};
	const record = ({ content, flags }: InteractionReplyOptions, inherited = placeholder) => {
		sent.push({ content, private: inherited?.private ?? flags === MessageFlags.Ephemeral });
	};
	return {
		state,
		sent,
		reply: vi.fn(async (message: InteractionReplyOptions) => {
			await acknowledge({ replied: true });
			record(message);
		}),
		deferReply: vi.fn(async (options?: InteractionDeferReplyOptions) => {
			const hidden = options?.flags === MessageFlags.Ephemeral;
			await acknowledge({ deferred: true, ephemeral: hidden });
			placeholder = { private: hidden };
		}),
		respond: vi.fn((_choices: unknown) => acknowledge({ responded: true })),
		/** Le premier après `deferReply` remplace l'attente : Discord ignore alors `Ephemeral`. */
		followUp: vi.fn((message: InteractionReplyOptions) => {
			record(message);
			placeholder = undefined;
			state.replied = true;
			return Promise.resolve();
		}),
		deleteReply: vi.fn(() => {
			placeholder = undefined;
			return Promise.resolve();
		}),
		/** Réponses qui modifient le message du composant : elles n'existent que pour lui. */
		componentOnly: {
			deferUpdate: vi.fn(() => acknowledge({ deferred: true })),
			update: vi.fn((_message: unknown) => acknowledge({ replied: true }))
		}
	};
}

export function fakeInteraction(options: FakeInteractionOptions = {}) {
	const { kind = 'slash', guildId = GUILD_ID, roleIds = [BUREAU_ROLE_ID] } = options;
	const { state, sent, componentOnly, ...responses } = fakeResponses();
	const isComponent = kind === 'button' || kind === 'menu' || kind === 'modal';
	const roles = { cache: new Map(roleIds.map((id) => [id, { id }])) };
	const interaction = Object.assign(state, responses, isComponent ? componentOnly : {}, {
		id: '3000',
		guildId,
		user: { id: options.userId ?? '4000' },
		member: 'member' in options ? options.member : guildId === null ? null : { roles },
		locale: options.locale ?? 'fr',
		appPermissions: new PermissionsBitField(
			(options.appPermissions ?? []).map((name) => PermissionsBitField.Flags[name])
		),
		commandName: options.commandName,
		customId: options.customId,
		options: options.options,
		isChatInputCommand: () => kind === 'slash',
		isMessageContextMenuCommand: () => kind === 'message',
		isUserContextMenuCommand: () => kind === 'user',
		isAutocomplete: () => kind === 'autocomplete',
		isButton: () => kind === 'button',
		isAnySelectMenu: () => kind === 'menu',
		isModalSubmit: () => kind === 'modal'
	});
	return {
		interaction: interaction as unknown as Interaction,
		sent,
		...responses,
		...componentOnly
	};
}

/** Membre d'une forme quelconque, pour éprouver la lecture de ses rôles. */
export function fakeMember(value: unknown): Interaction['member'] {
	return value as Interaction['member'];
}

export function fakeGuild(): Guild {
	return { id: GUILD_ID, roles: { everyone: { id: GUILD_ID } } } as unknown as Guild;
}

export interface FakeChannelOptions {
	/** Permissions du bot dans ce salon. */
	readonly allow?: readonly PermissionName[];
	/** Rôles qui voient ce salon. */
	readonly visibleTo?: readonly string[];
}

export function fakeChannel({ allow = [], visibleTo = [] }: FakeChannelOptions = {}) {
	const send = vi.fn((message: string | { embeds?: readonly unknown[] }) => {
		const needed: PermissionName[] = ['ViewChannel', 'SendMessages'];
		if (typeof message !== 'string' && message.embeds !== undefined) {
			needed.push('EmbedLinks');
		}
		return needed.every((name) => allow.includes(name))
			? Promise.resolve()
			: Promise.reject(discordError(50013));
	});
	const channel = {
		id: '5000',
		send,
		permissionsFor: (role: string | { id: string }) => {
			const visible = visibleTo.includes(typeof role === 'string' ? role : role.id);
			return new PermissionsBitField(visible ? PermissionsBitField.Flags.ViewChannel : 0n);
		}
	};
	return { channel: channel as unknown as TextChannel, send };
}

/**
 * Commande telle que discord.js la construit depuis une réponse de Discord : sa
 * comparaison est la vraie.
 */
function registeredCommand(data: object, index: number): ApplicationCommand {
	const Command = ApplicationCommand as unknown as new (
		client: Client,
		data: object
	) => ApplicationCommand;
	const id = String(6000 + index);
	return new Command(undefined as unknown as Client, {
		id,
		application_id: '7000',
		version: '1',
		...data
	});
}

/** Serveur dont les commandes sont celles que Discord renverrait. */
export function fakeCommandGuild(registered: readonly object[]) {
	const commands = new Collection(
		registered.map(registeredCommand).map((command) => [command.id, command])
	);
	const fetch = vi.fn((_options: { withLocalizations?: boolean }) => Promise.resolve(commands));
	const set = vi.fn((_commands: readonly ApplicationCommandDataResolvable[]) =>
		Promise.resolve(commands)
	);
	const guild = { id: GUILD_ID, commands: { fetch, set } };
	return { guild: guild as unknown as Guild, fetch, set };
}

/** Ce que Discord garde d'un envoi : des champs par défaut en plus, `required: false` en moins. */
export function asRegistered(sent: readonly ApplicationCommandDataResolvable[]): object[] {
	const bodies = JSON.parse(
		JSON.stringify(sent, (key, value: unknown) =>
			key === 'required' && value === false ? undefined : value
		)
	) as object[];
	return bodies.map((body) => ({
		name_localizations: null,
		description: '',
		description_localizations: null,
		nsfw: false,
		...body
	}));
}

export interface FakeStartupOptions {
	/** Permissions du bot sur le serveur ; `null` si son membre est inconnu. */
	readonly permissions: readonly (PermissionName | 'Administrator')[] | null;
}

/** Serveur avec le rôle bureau, et le membre du bot. */
export function fakeStartupGuild({ permissions }: FakeStartupOptions): Guild {
	const me =
		permissions === null
			? null
			: {
					permissions: new PermissionsBitField(
						permissions.map((name) => PermissionsBitField.Flags[name])
					)
				};
	const roles = { cache: new Map([[BUREAU_ROLE_ID, { id: BUREAU_ROLE_ID }]]) };
	return { id: GUILD_ID, roles, members: { me } } as unknown as Guild;
}

/** Serveur complet pour le démarrage : rôle, membre du bot et commandes. */
export function fakeAppGuild({ permissions }: FakeStartupOptions = { permissions: [] }) {
	const { guild: commands, fetch, set } = fakeCommandGuild([]);
	const guild = Object.assign(fakeStartupGuild({ permissions }), { commands: commands.commands });
	return { guild, fetch, set };
}

/**
 * Client dont la connexion réussit aussitôt, sauf si un test remplace `login`.
 * Comme dans discord.js, seul le premier `destroy` agit : une passerelle ouverte
 * après lui le reste, et `isReady` ne le montre pas.
 */
export function fakeClient(guild: Guild) {
	const events = new EventEmitter();
	const shard = { status: Status.Connecting };
	const state = { open: false, ready: false, destroyed: false };
	/** La passerelle s'ouvre, sans que le client soit prêt. */
	const openGateway = () => {
		state.open = true;
	};
	const becomeReady = () => {
		openGateway();
		state.ready = true;
		shard.status = Status.Ready;
		events.emit('clientReady');
	};
	const login = vi.fn((token: string) => {
		becomeReady();
		return Promise.resolve(token);
	});
	const destroy = vi.fn(() => {
		if (!state.destroyed) {
			state.destroyed = true;
			state.open = false;
		}
		return Promise.resolve();
	});
	const fetch = vi.fn((_guildId: string) => Promise.resolve(guild));
	const client = Object.assign(events, {
		login,
		destroy,
		guilds: { fetch },
		ws: { shards: new Collection([[0, shard]]) },
		isReady: () => state.ready && !state.destroyed
	});
	return {
		client: client as unknown as Client,
		events,
		shard,
		login,
		destroy,
		fetch,
		openGateway,
		becomeReady,
		isOpen: () => state.open
	};
}
