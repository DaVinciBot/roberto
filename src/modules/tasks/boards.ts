/*
 * Les tableaux des pôles : un message par pôle, dans un salon existant. Pour un même
 * tableau, une seule opération à la fois ; les tableaux sont indépendants.
 * L'audit peut prendre environ 10 s : l'appelant diffère sa réponse avant.
 */

import { PermissionFlagsBits, type Guild, type TextChannel } from 'discord.js';
import type { AuditEntry, AuditLog } from '../../core/audit.js';
import type { Translate } from '../../core/i18n.js';
import type { PermissionName } from '../../core/permissions.js';
import { PERMISSION_BITS } from '../../discord/definitions.js';
import type { Accounts } from './accounts.js';
import {
	createPublisher,
	deleteQuietly,
	fingerprint,
	sendBoard,
	type LiveBoard,
	type PublisherDeps
} from './boardPublisher.js';
import type { TaskCache } from './cache.js';
import { dayOf } from './domain/dates.js';
import { renderBoard, type MessagePayload } from './views/board.js';

export type InstallResult =
	| 'installed'
	| 'categoryNotAllowed'
	| 'hiddenFromBureau'
	| 'channelTaken'
	| { missing: PermissionName[] };

export const BOARD_PERMISSIONS = ['ViewChannel', 'SendMessages', 'EmbedLinks'] as const;

export interface Boards {
	/** Charge les tableaux enregistrés et lance leur actualisation, sans l'attendre. */
	start(guild: Guild): Promise<void>;
	install(actorId: string, poleId: string, channel: TextChannel): Promise<InstallResult>;
	/** Dit si le pôle avait un tableau. */
	remove(actorId: string, poleId: string): Promise<boolean>;
	/** Ne rejette jamais. */
	refresh(poleIds: ReadonlySet<string>): Promise<void>;
	refreshAll(): Promise<void>;
	poleOfChannel(channelId: string): string | undefined;
	channelOfPole(poleId: string): string | undefined;
}

export type BoardsDeps = PublisherDeps & {
	readonly cache: Pick<TaskCache, 'all' | 'poles' | 'members' | 'stale' | 'updatedAt'>;
	readonly accounts: Pick<Accounts, 'discordIdOf'>;
	readonly audit: AuditLog;
	readonly now: () => Date;
	readonly t: Translate;
	readonly allowedCategoryIds: readonly string[];
	readonly bureauRoleId: string;
};

interface State {
	/** Par pôle. */
	readonly boards: Map<string, LiveBoard>;
	guild?: Guild;
}

/** Une file par clé ; un échec ne bloque pas la suite. */
function createLocks() {
	const last = new Map<string, Promise<unknown>>();
	return <T>(key: string, run: () => Promise<T>): Promise<T> => {
		const result = (last.get(key) ?? Promise.resolve()).then(run);
		last.set(
			key,
			result.catch(() => undefined)
		);
		return result;
	};
}

type Lock = ReturnType<typeof createLocks>;

function createRendering({ cache, accounts, now, t }: BoardsDeps) {
	return (poleId: string): MessagePayload | undefined => {
		const pole = cache.poles().find(({ id }) => id === poleId);
		const context = {
			today: dayOf(now()),
			accounts,
			members: cache.members(),
			...(cache.stale && { stale: cache.updatedAt })
		};
		return pole && renderBoard(pole, cache.all(), context, t);
	};
}

/** Les demandes arrivées pendant une publication en donnent une seule ensuite. */
function createRefresh(deps: BoardsDeps, state: State, lock: Lock) {
	const publish = createPublisher(deps, state.boards);
	const render = createRendering(deps);
	const queued = new Map<string, Promise<void>>();

	function one(poleId: string): Promise<void> {
		let next = queued.get(poleId);
		if (!next) {
			next = lock(poleId, async () => {
				queued.delete(poleId);
				if (state.guild) {
					await publish(state.guild, poleId, () => render(poleId));
				}
			});
			queued.set(poleId, next);
		}
		return next;
	}

	return async (poleIds: Iterable<string>): Promise<void> => {
		await Promise.all([...poleIds].map(one));
	};
}

const poleOf = ({ boards }: State, channelId: string): string | undefined =>
	[...boards].find(([, board]) => board.channelId === channelId)?.[0];

/** Pourquoi le salon ne peut pas porter le tableau de ce pôle, ou rien. */
function refusal(
	{ allowedCategoryIds, bureauRoleId }: BoardsDeps,
	state: State,
	poleId: string,
	channel: TextChannel
): Exclude<InstallResult, 'installed'> | undefined {
	if (channel.parentId === null || !allowedCategoryIds.includes(channel.parentId)) {
		return 'categoryNotAllowed';
	}
	if (!channel.permissionsFor(bureauRoleId)?.has(PermissionFlagsBits.ViewChannel)) {
		return 'hiddenFromBureau';
	}
	const { me } = channel.guild.members;
	const held = me && channel.permissionsFor(me);
	const missing = BOARD_PERMISSIONS.filter((name) => !held?.has(PERMISSION_BITS[name]));
	if (missing.length > 0) {
		return { missing };
	}
	const owner = poleOf(state, channel.id);
	return owner === undefined || owner === poleId ? undefined : 'channelTaken';
}

/** Le message d'un tableau retiré ou déplacé ; son échec est seulement journalisé. */
async function discard({ logger }: BoardsDeps, state: State, board: LiveBoard): Promise<void> {
	try {
		const channel = await state.guild?.channels.fetch(board.channelId);
		if (channel?.isTextBased()) {
			await deleteQuietly(logger, channel, board.messageId);
		}
	} catch {
		// Le salon n'existe plus : son message non plus.
	}
}

async function load({ repository }: BoardsDeps, state: State): Promise<void> {
	for (const { poleId, channelId, messageId } of await repository.list()) {
		state.boards.set(poleId, { channelId, messageId });
	}
}

/** La réponse d'une écriture faite peut s'être perdue : seule la base le sait. */
async function reload({ repository }: BoardsDeps, state: State, poleId: string): Promise<void> {
	const saved = (await repository.list()).find((board) => board.poleId === poleId);
	if (saved) {
		const { channelId, messageId } = saved;
		state.boards.set(poleId, { channelId, messageId });
	} else {
		state.boards.delete(poleId);
	}
}

async function place(
	deps: BoardsDeps,
	state: State,
	poleId: string,
	channel: TextChannel
): Promise<InstallResult> {
	const refused = refusal(deps, state, poleId, channel);
	if (refused !== undefined) {
		return refused;
	}
	const payload = createRendering(deps)(poleId);
	if (!payload) {
		throw new Error('pôle inconnu');
	}
	const previous = state.boards.get(poleId);
	const sent = await sendBoard(deps, poleId, channel, payload);
	const { channelId, messageId } = sent;
	state.boards.set(poleId, { channelId, messageId, published: fingerprint(payload) });
	if (previous) {
		await discard(deps, state, previous);
	}
	return 'installed';
}

/** Installer et retirer : une à la fois, tous pôles confondus, et auditées. */
function createAdministration(deps: BoardsDeps, state: State, lock: Lock) {
	const { repository, audit } = deps;
	const inTurn = <T>(poleId: string, run: () => Promise<T>): Promise<T> =>
		lock('', () =>
			lock(poleId, async () => {
				try {
					return await run();
				} catch (error) {
					await reload(deps, state, poleId).catch(() => undefined);
					throw error;
				}
			})
		);

	/** Un échec est audité avant de remonter. */
	async function attempt<T>(entry: () => Omit<AuditEntry, 'result'>, run: () => Promise<T>) {
		try {
			return await run();
		} catch (error) {
			await audit.record({ ...entry(), result: 'failure' });
			throw error;
		}
	}

	return {
		async install(actorId: string, poleId: string, channel: TextChannel) {
			const details = { channelId: channel.id };
			const entry = { actorId, action: 'board.install', target: poleId, details };
			const outcome = await attempt(
				() => entry,
				() => inTurn(poleId, () => place(deps, state, poleId, channel))
			);
			const result = outcome === 'installed' ? 'success' : 'failure';
			await audit.record({ ...entry, result });
			return outcome;
		},

		async remove(actorId: string, poleId: string) {
			let entry: Omit<AuditEntry, 'result'> = {
				actorId,
				action: 'board.remove',
				target: poleId
			};
			const removed = await attempt(
				() => entry,
				() =>
					inTurn(poleId, async () => {
						const board = state.boards.get(poleId);
						if (!board) {
							return false;
						}
						entry = { ...entry, details: { channelId: board.channelId } };
						await repository.remove(poleId);
						state.boards.delete(poleId);
						await discard(deps, state, board);
						return true;
					})
			);
			await audit.record({ ...entry, result: removed ? 'success' : 'failure' });
			return removed;
		}
	};
}

export function createBoards(deps: BoardsDeps): Boards {
	const state: State = { boards: new Map() };
	const lock = createLocks();
	const refresh = createRefresh(deps, state, lock);
	const refreshAll = (): Promise<void> => refresh(state.boards.keys());

	return {
		...createAdministration(deps, state, lock),
		async start(guild) {
			state.guild = guild;
			await load(deps, state);
			void refreshAll();
		},
		refresh,
		refreshAll,
		poleOfChannel: (channelId) => poleOf(state, channelId),
		channelOfPole: (poleId) => state.boards.get(poleId)?.channelId
	};
}
