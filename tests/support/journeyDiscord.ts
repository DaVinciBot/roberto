/*
 * Le Discord des parcours complets : le serveur, ses salons, ses membres et leurs messages
 * privés, assemblés depuis les doubles des autres bancs. Le bot n'y a que les permissions
 * qu'on lui accorde, et une commande n'accepte que les options qu'il a enregistrées.
 */

import { PermissionsBitField, type Guild } from 'discord.js';
import { expect } from 'vitest';
import type { PermissionName } from '../../src/core/permissions.js';
import { PERMISSION_BITS } from '../../src/discord/definitions.js';
import { createBoardGuild } from './boards.js';
import { BUREAU_ROLE_ID, fakeCommandGuild } from './discord.js';
import { apiError, createBox } from './remindersHarness.js';

interface SentOption {
	readonly name: string;
	readonly type: number;
	readonly options?: readonly SentOption[];
	readonly choices?: readonly { readonly value: unknown }[];
}

/** Sous-commande, au sens de l'API. */
const SUBCOMMAND = 1;

export interface SlashInput {
	readonly sub?: string;
	/** Par nom d'option ; un membre se donne par son identifiant. */
	readonly options?: Readonly<Record<string, string | boolean | number>>;
}

export function createJourneyServer(memberIds: readonly string[]) {
	const now = () => new Date();
	const boards = createBoardGuild();
	const boxes = new Map(memberIds.map((id) => [id, createBox(now)]));
	const commands = fakeCommandGuild([]);
	const role = { id: BUREAU_ROLE_ID };
	const roles = { cache: new Map([[BUREAU_ROLE_ID, role]]) };
	let granted: readonly PermissionName[] = [];

	const dm = (id: string) => {
		const box = boxes.get(id);
		if (!box) {
			throw apiError(10007, 404);
		}
		return box;
	};
	const member = async ({ user }: { user: string }) => {
		const box = await Promise.resolve().then(() => dm(user));
		return { id: user, roles, createDM: () => Promise.resolve({ send: box.send }) };
	};

	const guild = boards.guild as unknown as {
		members: { me: { permissions?: PermissionsBitField }; fetch: typeof member };
		roles: unknown;
		commands: unknown;
	};
	// Le même objet `me` : les salons le reconnaissent pour calculer les droits du bot.
	guild.members.fetch = member;
	guild.roles = { ...roles, fetch: () => Promise.resolve(role) };
	guild.commands = commands.guild.commands;

	/** Les options de la commande telle que le bot l'a enregistrée. */
	function declared(commandName: string, sub: string | undefined): readonly SentOption[] {
		const bodies = JSON.parse(JSON.stringify(commands.set.mock.calls.at(-1)?.[0] ?? [])) as {
			name: string;
			options?: SentOption[];
		}[];
		const command = bodies.find(({ name }) => name === commandName);
		expect(command, `commande /${commandName}`).toBeDefined();
		const all = command?.options ?? [];
		if (sub === undefined) {
			return all;
		}
		const found = all.find(({ name, type }) => name === sub && type === SUBCOMMAND);
		expect(found, `/${commandName} ${sub}`).toBeDefined();
		return found?.options ?? [];
	}

	/** Comme discord.js, après la validation de Discord sur les options et leurs choix. */
	function slashOptions(commandName: string, { sub, options = {} }: SlashInput) {
		const known = declared(commandName, sub);
		for (const [name, value] of Object.entries(options)) {
			const option = known.find((one) => one.name === name);
			expect(option, `option ${name}`).toBeDefined();
			if (option?.choices) {
				expect(option.choices.map((choice) => choice.value)).toContain(value);
			}
		}
		const read = (name: string) => options[name] ?? null;
		const user = (name: string) => {
			const id = options[name];
			return id === undefined ? null : { id, bot: false };
		};
		return {
			getSubcommand: () => sub,
			getString: read,
			getBoolean: read,
			getInteger: read,
			getUser: user,
			getMember: () => ({ roles }),
			getChannel: (name: string) => boards.channels.get(String(read(name)))?.channel ?? null
		};
	}

	return {
		...boards,
		guild: guild as unknown as Guild,
		dm,
		slashOptions,
		/** Les permissions du rôle du bot, sur le serveur et dans chaque salon. */
		grant(names: readonly PermissionName[]): void {
			granted = names;
			guild.members.me.permissions = new PermissionsBitField(
				names.map((name) => PERMISSION_BITS[name])
			);
			for (const channel of boards.channels.values()) {
				channel.held.bot = names;
			}
		},
		get granted() {
			return granted;
		}
	};
}

export type JourneyServer = ReturnType<typeof createJourneyServer>;
