/*
 * Un serveur et des salons pour les tableaux, et le module des tâches branché dessus. Les
 * erreurs sont de vraies `DiscordAPIError` et les droits de vrais `PermissionsBitField` ;
 * les envois sont sérialisés comme par la bibliothèque, qui valide alors les limites.
 */

import {
	ChannelType,
	DiscordAPIError,
	PermissionsBitField,
	type ActionRowBuilder,
	type ButtonBuilder,
	type EmbedBuilder,
	type Guild
} from 'discord.js';
import { vi } from 'vitest';
import type { AuditEntry } from '../../src/core/audit.js';
import { createI18n } from '../../src/core/i18n.js';
import type { PermissionName } from '../../src/core/permissions.js';
import { createRouter } from '../../src/discord/router.js';
import type { Task } from '../../src/modules/tasks/domain/task.js';
import { createTasksModule } from '../../src/modules/tasks/index.js';
import fr from '../../src/modules/tasks/locales/fr.json' with { type: 'json' };
import { captureLogger } from '../adapters/support.js';
import { BUREAU_ROLE_ID, fakeInteraction, GUILD_ID } from './discord.js';
import { createMemoryRepository } from './memoryRepository.js';
import { createMemoryStore, deferred, settle } from './memoryStore.js';
import { config, moduleDeps } from './modules.js';

export const CATEGORY_ID = '8000';
export const POLE = { id: 'pole-tresorerie', name: '💰 Trésorerie' };
export const OTHER_POLE = { id: 'pole-events', name: '🎉 Events' };

export const publicT = createI18n({ tasks: { fr } }).public;

export function discordError(code: number): DiscordAPIError {
	return new DiscordAPIError(
		{ code, message: 'Erreur de Discord' },
		code,
		403,
		'PATCH',
		'https://discord.invalid',
		{ files: undefined, body: undefined }
	);
}

interface Payload {
	readonly embeds: readonly EmbedBuilder[];
	readonly components: readonly ActionRowBuilder<ButtonBuilder>[];
	readonly allowedMentions: unknown;
	readonly nonce?: string;
	readonly enforceNonce?: boolean;
}

/** Ce que Discord reçoit d'un tableau. */
function serialized({ embeds, components, allowedMentions }: Payload) {
	return {
		embed: embeds[0]?.toJSON() ?? {},
		components: components.map((row) => row.toJSON()),
		allowedMentions
	};
}

export type Stored = ReturnType<typeof serialized>;

export interface ChannelOptions {
	readonly parentId?: string | null;
	readonly bot?: readonly PermissionName[];
	readonly bureauSees?: boolean;
	readonly type?: ChannelType;
}

const ALL: readonly PermissionName[] = ['ViewChannel', 'SendMessages', 'EmbedLinks'];

const bits = (names: readonly PermissionName[]) =>
	new PermissionsBitField(names.map((name) => PermissionsBitField.Flags[name])).freeze();

function createMessages(id: string, allowed: (name: PermissionName) => boolean) {
	const messages = new Map<string, Stored>();
	const failures: number[] = [];
	const gates: Promise<void>[] = [];
	const nonces = new Map<string, string>();
	const sent: { nonce: string | undefined; enforceNonce: boolean | undefined }[] = [];
	let lost = 0;
	let count = 0;

	/** L'échec demandé, le droit de voir, puis l'existence du message. */
	async function call<T>(run: () => T): Promise<T> {
		await gates.shift();
		const code = failures.shift() ?? (allowed('ViewChannel') ? undefined : 50001);
		if (code !== undefined) {
			throw discordError(code);
		}
		return run();
	}

	const known = (messageId: string): void => {
		if (!messages.has(messageId)) {
			throw discordError(10008);
		}
	};

	const send = vi.fn((payload: Payload) =>
		call(() => {
			if (!allowed('SendMessages') || !allowed('EmbedLinks')) {
				throw discordError(50013);
			}
			const { nonce, enforceNonce } = payload;
			sent.push({ nonce, enforceNonce });
			// Comme Discord : un « nonce » imposé déjà vu rend le message existant.
			let messageId = enforceNonce && nonce !== undefined ? nonces.get(nonce) : undefined;
			if (messageId === undefined) {
				count += 1;
				messageId = `${id}${String(count).padStart(3, '0')}`;
				messages.set(messageId, serialized(payload));
				if (nonce !== undefined) {
					nonces.set(nonce, messageId);
				}
			}
			if (lost > 0) {
				lost -= 1;
				// Comme `@discordjs/rest` quand le délai expire.
				throw Object.assign(new Error('requête abandonnée'), { name: 'AbortError' });
			}
			return { id: messageId };
		})
	);
	const edit = vi.fn((messageId: string, payload: Payload) =>
		call(() => {
			known(messageId);
			messages.set(messageId, serialized(payload));
			return { id: messageId };
		})
	);
	const remove = vi.fn((messageId: string) =>
		call(() => {
			known(messageId);
			messages.delete(messageId);
		})
	);
	return {
		messages,
		send,
		edit,
		remove,
		sent,
		/** Le prochain envoi arrive, mais sa réponse se perd. */
		loseReply: () => void (lost += 1),
		fail: (code: number) => void failures.push(code),
		/** Retient le prochain appel jusqu'à `release`. */
		hold: () => {
			const { promise, release } = deferred();
			gates.push(promise);
			return { release };
		}
	};
}

function createChannel(id: string, guild: { members: { me: object } }, options: ChannelOptions) {
	const { parentId = CATEGORY_ID, bureauSees = true, type = ChannelType.GuildText } = options;
	const held = { bot: options.bot ?? ALL };
	const fake = createMessages(id, (name) => held.bot.includes(name));
	const channel = {
		id,
		type,
		parentId,
		guild,
		isTextBased: () => true,
		permissionsFor: (target: unknown) => {
			if (target === guild.members.me) {
				return bits(held.bot);
			}
			return bits(target === BUREAU_ROLE_ID && bureauSees ? ['ViewChannel'] : []);
		},
		send: fake.send,
		messages: { edit: fake.edit, delete: fake.remove }
	};
	return { ...fake, channel, held };
}

export type FakeBoardChannel = ReturnType<typeof createChannel>;

export function createBoardGuild() {
	const channels = new Map<string, FakeBoardChannel>();
	const guild = {
		id: GUILD_ID,
		members: { me: {} },
		channels: {
			fetch: (id: string) => {
				const found = channels.get(id);
				return found ? Promise.resolve(found.channel) : Promise.reject(discordError(10003));
			}
		}
	};
	const add = (id: string, options: ChannelOptions = {}) => {
		const created = createChannel(id, guild, options);
		channels.set(id, created);
		return created;
	};
	return { guild: guild as unknown as Guild, channels, add };
}

export interface RunOptions {
	readonly pole?: string;
	/** L'option `salon`. */
	readonly channel?: FakeBoardChannel;
	/** Le salon où la commande est lancée. */
	readonly here?: FakeBoardChannel;
}

export interface HarnessOptions {
	readonly tasks?: readonly Task[];
}

function fakeOptions(subcommand: string, { pole = POLE.id, channel }: RunOptions) {
	return {
		getSubcommand: () => subcommand,
		getString: () => pole,
		getChannel: () => channel?.channel ?? null,
		getFocused: () => ''
	};
}

export function createBoardsHarness({ tasks = [] }: HarnessOptions = {}) {
	if (!config.tasks) {
		throw new Error('configuration inerte sans tâches');
	}
	const clock = { now: new Date('2026-12-28T12:00:00Z') };
	const entries: AuditEntry[] = [];
	const alert = vi.fn(() => Promise.resolve());
	const { logger, output } = captureLogger();
	const store = createMemoryStore(() => clock.now, tasks);
	store.directory.poles.push(POLE, OTHER_POLE);
	const repository = createMemoryRepository();
	const server = createBoardGuild();
	const module = createTasksModule(
		{ ...config.tasks, boardCategoryIds: [CATEGORY_ID] },
		{
			...moduleDeps,
			now: () => clock.now,
			logger,
			alerter: { alert },
			t: publicT,
			audit: { record: (entry) => Promise.resolve(void entries.push(entry)) },
			repository,
			store,
			bureauRoleId: BUREAU_ROLE_ID
		}
	);
	const i18n = createI18n({ tasks: module.locales });
	const route = createRouter(
		{ guildId: GUILD_ID, roles: { bureau: BUREAU_ROLE_ID } },
		{ modules: [module], i18n, logger, alerter: { alert }, isAvailable: () => true }
	);
	const start = async () => {
		await module.start?.(server.guild);
		await settle();
	};

	/** Lance `/tableau` avec les seules permissions déclarées : aucune. */
	async function run(subcommand: string, options: RunOptions = {}) {
		const fake = fakeInteraction({
			commandName: 'tableau',
			appPermissions: [],
			options: fakeOptions(subcommand, options)
		});
		Object.assign(fake.interaction, { channel: options.here?.channel ?? null });
		await route(fake.interaction);
		await settle();
		return fake;
	}

	async function suggest(subcommand: string) {
		const fake = fakeInteraction({
			kind: 'autocomplete',
			commandName: 'tableau',
			options: fakeOptions(subcommand, {})
		});
		await route(fake.interaction);
		return fake.respond.mock.calls[0]?.[0] as { name: string; value: string }[];
	}

	/** Lance `/compte` pour l'auteur, avec le compte Notion donné. */
	async function compte(subcommand: string, notion = '') {
		const roles = { cache: new Map([[BUREAU_ROLE_ID, { id: BUREAU_ROLE_ID }]]) };
		const fake = fakeInteraction({
			commandName: 'compte',
			appPermissions: [],
			options: {
				getSubcommand: () => subcommand,
				getUser: () => ({ id: '4000', bot: false }),
				getMember: () => ({ roles }),
				getString: () => notion
			}
		});
		await route(fake.interaction);
		await settle();
		return fake;
	}

	const job = async (name: string): Promise<void> => {
		await module.jobs.find((one) => one.name === name)?.run(clock.now);
		await settle();
	};

	return {
		...server,
		module,
		store,
		repository,
		entries,
		alert,
		output,
		clock,
		start,
		run,
		suggest,
		compte,
		job,
		/** Une minute plus tard, la lecture des changements. */
		sync: () => {
			clock.now = new Date(clock.now.getTime() + 60_000);
			return job('sync');
		}
	};
}
