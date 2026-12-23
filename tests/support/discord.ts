/*
 * Faux objets Discord, partagés par les tests. Seul ce fichier les convertit vers
 * les types de discord.js : ils ne portent que ce que le code testé lit.
 */

import {
	PermissionsBitField,
	type Guild,
	type Interaction,
	type InteractionDeferReplyOptions,
	type TextChannel
} from 'discord.js';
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
}

/** Erreur à la manière de Discord : un code, et un message à ne jamais recopier. */
function discordError(code: number): Error {
	return Object.assign(new Error('Erreur de l’API Discord'), { name: 'DiscordAPIError', code });
}

/** Réponses d'une interaction : comme Discord, elle ne se prend en charge qu'une fois. */
function fakeResponses() {
	const state = {
		replied: false,
		deferred: false,
		responded: false,
		ephemeral: null as boolean | null
	};
	const acknowledge = (change: Partial<typeof state>): Promise<void> => {
		if (state.replied || state.deferred || state.responded) {
			return Promise.reject(discordError(40060));
		}
		Object.assign(state, change);
		return Promise.resolve();
	};
	return {
		state,
		reply: vi.fn((_message: unknown) => acknowledge({ replied: true })),
		deferReply: vi.fn((options?: InteractionDeferReplyOptions) =>
			acknowledge({ deferred: true, ephemeral: options?.flags !== undefined })
		),
		deferUpdate: vi.fn(() => acknowledge({ deferred: true })),
		respond: vi.fn((_choices: unknown) => acknowledge({ responded: true })),
		followUp: vi.fn((_message: unknown) => {
			state.replied = true;
			return Promise.resolve();
		}),
		deleteReply: vi.fn(() => Promise.resolve())
	};
}

export function fakeInteraction(options: FakeInteractionOptions = {}) {
	const { kind = 'slash', guildId = GUILD_ID, roleIds = [BUREAU_ROLE_ID] } = options;
	const { state, ...responses } = fakeResponses();
	const roles = { cache: new Map(roleIds.map((id) => [id, { id }])) };
	const interaction = Object.assign(state, responses, {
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
		isChatInputCommand: () => kind === 'slash',
		isMessageContextMenuCommand: () => kind === 'message',
		isUserContextMenuCommand: () => kind === 'user',
		isAutocomplete: () => kind === 'autocomplete',
		isButton: () => kind === 'button',
		isAnySelectMenu: () => kind === 'menu',
		isModalSubmit: () => kind === 'modal'
	});
	return { interaction: interaction as unknown as Interaction, ...responses };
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
