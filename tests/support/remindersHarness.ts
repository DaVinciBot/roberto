/*
 * Le module des tâches branché sur un serveur pour les rappels. Comme discord.js, la lecture
 * d'un membre rend son cache sauf `force`, un « nonce » imposé déjà vu ne crée pas de second
 * message, et les refus sont de vraies `DiscordAPIError`.
 */

import { DiscordAPIError, type EmbedBuilder, type Guild } from 'discord.js';
import { vi } from 'vitest';
import type { AuditEntry } from '../../src/core/audit.js';
import { createI18n } from '../../src/core/i18n.js';
import { createRouter } from '../../src/discord/router.js';
import type { BureauSettings } from '../../src/modules/tasks/domain/settings.js';
import type { Task } from '../../src/modules/tasks/domain/task.js';
import { createTasksModule } from '../../src/modules/tasks/index.js';
import { captureLogger } from '../adapters/support.js';
import { CATEGORY_ID, OTHER_POLE, POLE, publicT } from './boards.js';
import { BUREAU_ROLE_ID, fakeInteraction, GUILD_ID } from './discord.js';
import { createMemoryRepository } from './memoryRepository.js';
import { createMemoryStore, deferred, settle, task } from './memoryStore.js';
import { config, moduleDeps } from './modules.js';

export const ADA = { discordId: '4001', notionId: 'notion-ada' };
export const BOB = { discordId: '4002', notionId: 'notion-bob' };
export const CHANNEL = '9001';

export function apiError(code: number, status = 403): DiscordAPIError {
	return new DiscordAPIError(
		{ code, message: 'Erreur de Discord' },
		code,
		status,
		'POST',
		'https://discord.invalid',
		{ files: undefined, body: undefined }
	);
}

/** Comme `@discordjs/rest` quand le délai expire. */
export const timeout = (): Error =>
	Object.assign(new Error('requête abandonnée'), { name: 'AbortError' });

interface Payload {
	readonly content?: string;
	readonly embeds?: readonly EmbedBuilder[];
	readonly allowedMentions?: unknown;
	readonly components?: readonly unknown[];
	readonly nonce?: string;
	readonly enforceNonce?: boolean;
}

export interface Received {
	readonly content: string;
	readonly text: string;
	readonly allowedMentions: unknown;
	readonly nonce: string | undefined;
}

interface Failure {
	readonly error: Error;
	/** Le message arrive quand même : seule la réponse se perd. */
	readonly delivered: boolean;
}

/** Une boîte de réception : un message privé ou un salon. */
function createBox() {
	const messages: Received[] = [];
	const attempts: (string | undefined)[] = [];
	const nonces = new Set<string>();
	const failures: Failure[] = [];
	const gates: Promise<void>[] = [];

	function deliver(payload: Payload): void {
		const { content = '', embeds = [], allowedMentions, nonce, enforceNonce } = payload;
		// Les limites de l'API, que les constructeurs ne vérifient pas tous.
		const embed = embeds[0]?.toJSON();
		const long = content.length > 2000 || (embed?.description ?? '').length > 4096;
		if (long || (nonce?.length ?? 0) > 25) {
			throw apiError(50035, 400);
		}
		if (enforceNonce && nonce !== undefined) {
			if (nonces.has(nonce)) {
				return;
			}
			nonces.add(nonce);
		}
		const text = [content, embed?.title, embed?.description].filter(Boolean).join('\n');
		messages.push({ content, text, allowedMentions, nonce });
	}

	const send = vi.fn(async (payload: Payload) => {
		attempts.push(payload.nonce);
		await gates.shift();
		const failure = failures.shift();
		if (!failure || failure.delivered) {
			deliver(payload);
		}
		if (failure) {
			throw failure.error;
		}
		return { id: String(messages.length) };
	});

	return {
		messages,
		attempts,
		send,
		fail: (error: Error, delivered = false) => void failures.push({ error, delivered }),
		hold: () => {
			const { promise, release } = deferred();
			gates.push(promise);
			return { release };
		}
	};
}

type Box = ReturnType<typeof createBox>;

function createServer() {
	const boxes = new Map<string, Box>();
	const roles = new Map<string, string[]>();
	const cached = new Map<string, unknown>();
	const fetches: { user: string; force: boolean | undefined }[] = [];
	const box = (id: string): Box => {
		const found = boxes.get(id) ?? createBox();
		boxes.set(id, found);
		return found;
	};
	const member = (id: string, held: readonly string[]) => ({
		id,
		roles: { cache: new Map(held.map((role) => [role, { id: role }])) },
		send: box(id).send
	});
	const fetch = vi.fn(({ user, force }: { user: string; force?: boolean }) => {
		fetches.push({ user, force });
		const known = force ? undefined : cached.get(user);
		if (known) {
			return Promise.resolve(known);
		}
		const held = roles.get(user);
		if (!held) {
			return Promise.reject(apiError(10007, 404));
		}
		const found = member(user, held);
		cached.set(user, found);
		return Promise.resolve(found);
	});
	const channel = (id: string) => ({
		id,
		isTextBased: () => true,
		permissionsFor: () => ({ has: () => true, missing: () => [] }),
		send: (payload: Payload) =>
			// Les tableaux ont des boutons : seuls les rappels et avis sont gardés.
			payload.components ? Promise.resolve({ id: '1' }) : box(id).send(payload),
		messages: { edit: () => Promise.resolve({}), delete: () => Promise.resolve() }
	});
	const guild = {
		id: GUILD_ID,
		members: { me: {}, fetch },
		channels: { fetch: (id: string) => Promise.resolve(channel(id)) }
	};
	return {
		guild: guild as unknown as Guild,
		box,
		roles,
		fetches,
		/** Le membre tel que le cache le garde encore. */
		remember: (id: string) => cached.set(id, member(id, roles.get(id) ?? []))
	};
}

export interface RemindersOptions {
	readonly tasks?: readonly Task[];
	/** Par défaut un lundi, à 8 h 59 à Paris. */
	readonly at?: string;
	/** Ce que le bureau a réglé ; `null` laisse les rappels désactivés. */
	readonly bureau?: Partial<BureauSettings> | null;
	/** Le pôle qui a un tableau, dans `CHANNEL`. */
	readonly board?: boolean;
}

/** Une tâche d'Ada due le 28 décembre. */
export const adaTask = (id: string, fields: Partial<Task> = {}): Task =>
	task(id, { assigneeIds: [ADA.notionId], due: { start: '2026-12-28' }, ...fields });

export async function createRemindersHarness(options: RemindersOptions = {}) {
	const { tasks = [], at = '2026-12-28T07:59:00Z', bureau = {}, board = false } = options;
	if (!config.tasks) {
		throw new Error('configuration inerte sans tâches');
	}
	const settings = { ...config.tasks, boardCategoryIds: [CATEGORY_ID] };
	const clock = { now: new Date(at) };
	const entries: AuditEntry[] = [];
	const alert = vi.fn(() => Promise.resolve());
	const { logger, output } = captureLogger();
	const store = createMemoryStore(() => clock.now, tasks);
	store.directory.poles.push(POLE, OTHER_POLE);
	store.directory.members.push(
		{ id: ADA.notionId, name: 'Ada' },
		{ id: BOB.notionId, name: 'Bob' }
	);
	const repository = createMemoryRepository();
	const server = createServer();
	for (const account of [ADA, BOB]) {
		await repository.accounts.link(account);
		server.roles.set(account.discordId, [BUREAU_ROLE_ID]);
	}
	if (bureau) {
		const current = await repository.settings.bureau();
		await repository.settings.saveBureau({ ...current, enabled: true, ...bureau });
	}
	if (board) {
		await repository.boards.save({ poleId: POLE.id, channelId: CHANNEL, messageId: '1' });
	}

	/** Un module neuf sur la même base : ce que fait un redémarrage. */
	async function boot() {
		const module = createTasksModule(settings, {
			...moduleDeps,
			now: () => clock.now,
			logger,
			alerter: { alert },
			t: publicT,
			audit: { record: (entry) => Promise.resolve(void entries.push(entry)) },
			repository,
			store,
			bureauRoleId: BUREAU_ROLE_ID
		});
		await module.start?.(server.guild);
		await settle();
		return module;
	}

	let module = await boot();

	const tick = async (): Promise<void> => {
		await module.jobs.find(({ name }) => name === 'rappels')?.run(clock.now);
		await settle();
	};
	/** Passe à cet instant, puis lance la tâche planifiée. */
	const tickAt = (instant: string): Promise<void> => {
		clock.now = new Date(instant);
		return tick();
	};
	/** `count` passages, un par minute. */
	const minutes = async (count: number): Promise<void> => {
		for (let index = 0; index < count; index += 1) {
			clock.now = new Date(clock.now.getTime() + 60_000);
			await tick();
		}
	};

	/** Lance une commande par le routeur, avec les seules permissions déclarées : aucune. */
	async function command(
		commandName: string,
		given: Record<string, unknown>,
		{ subcommand = '', userId = ADA.discordId } = {}
	) {
		const read = (name: string) => given[name] ?? null;
		const fake = fakeInteraction({
			commandName,
			userId,
			appPermissions: [],
			options: {
				getSubcommand: () => subcommand,
				getString: read,
				getBoolean: read,
				getInteger: read,
				getUser: (name: string) => {
					const id = given[name];
					return id === undefined ? null : { id };
				}
			}
		});
		Object.assign(fake.interaction, { channelId: '7000' });
		const i18n = createI18n({ tasks: module.locales });
		const route = createRouter(
			{ guildId: GUILD_ID, roles: { bureau: BUREAU_ROLE_ID } },
			{ modules: [module], i18n, logger, alerter: { alert }, isAvailable: () => true }
		);
		await route(fake.interaction);
		await settle();
		return fake;
	}

	return {
		...server,
		dm: (discordId: string = ADA.discordId) => server.box(discordId),
		channel: () => server.box(CHANNEL),
		store,
		repository,
		entries,
		alert,
		output,
		clock,
		tick,
		tickAt,
		minutes,
		command,
		get module() {
			return module;
		},
		restart: async () => {
			module = await boot();
		}
	};
}
