/*
 * Les tableaux des pôles : un message par pôle, dans un salon existant. Pour un même
 * tableau, une seule opération à la fois ; les tableaux sont indépendants.
 * L'audit peut prendre environ 10 s : l'appelant diffère sa réponse avant.
 */

import {
	DiscordAPIError,
	PermissionFlagsBits,
	RESTJSONErrorCodes,
	type Guild,
	type TextChannel
} from 'discord.js';
import type { AuditEntry, AuditLog } from '../../core/audit.js';
import { describeError } from '../../core/errors.js';
import type { Translate } from '../../core/i18n.js';
import type { PermissionName } from '../../core/permissions.js';
import { PERMISSION_BITS } from '../../discord/definitions.js';
import type { Accounts } from './accounts.js';
import {
	createPublisher,
	createSender,
	deleteQuietly,
	fingerprint,
	type LiveBoard,
	type PublisherDeps,
	type Sender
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
	/** `force` : publie même un contenu inchangé. */
	refreshAll(options?: { force: boolean }): Promise<void>;
	/** Actualise les tableaux dont la dernière publication a échoué, leur délai passé. */
	retry(now: Date): Promise<void>;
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
	/** Les pôles à relire : après un échec, la base n'a pas répondu non plus. */
	readonly unread: Set<string>;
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
function createRefresh(deps: BoardsDeps, state: State, lock: Lock, send: Sender) {
	const publish = createPublisher(deps, state.boards, send);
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
	} catch (error) {
		// Un salon qui n'existe plus n'a plus de message.
		if (error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownChannel) {
			return;
		}
		const context = { channelId: board.channelId, err: describeError(error) };
		logger.warn(context, 'tâches : message de tableau non supprimé');
	}
}

async function load({ repository }: BoardsDeps, state: State): Promise<void> {
	for (const { poleId, channelId, messageId } of await repository.list()) {
		state.boards.set(poleId, { channelId, messageId });
	}
}

/**
 * La réponse d'une écriture faite peut s'être perdue : seule la base le sait. Le message
 * qu'elle ne désigne plus est supprimé.
 */
async function reload(deps: BoardsDeps, state: State, poleId: string): Promise<void> {
	const saved = (await deps.repository.list()).find((board) => board.poleId === poleId);
	const previous = state.boards.get(poleId);
	state.unread.delete(poleId);
	if (saved?.messageId === previous?.messageId) {
		return;
	}
	if (saved) {
		// Son message a pu être supprimé faute de réponse : à vérifier sans attendre.
		const { channelId, messageId } = saved;
		state.boards.set(poleId, { channelId, messageId, retryAt: deps.now().getTime() });
	} else {
		state.boards.delete(poleId);
	}
	if (previous) {
		await discard(deps, state, previous);
	}
}

async function place(
	{ deps, state, send }: { deps: BoardsDeps; state: State; send: Sender },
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
	const { board, fresh } = await send(poleId, channel, payload);
	const { channelId, messageId } = board;
	state.boards.set(poleId, {
		channelId,
		messageId,
		...(fresh ? { published: fingerprint(payload) } : { retryAt: deps.now().getTime() })
	});
	if (previous) {
		await discard(deps, state, previous);
	}
	return 'installed';
}

/** Une opération d'administration à la fois ; après un échec, la base est relue. */
function createInTurn({ deps, state }: { deps: BoardsDeps; state: State }, lock: Lock) {
	return <T>(poleId: string, run: () => Promise<T>): Promise<T> =>
		lock('', () =>
			lock(poleId, async () => {
				try {
					return await run();
				} catch (error) {
					await reload(deps, state, poleId).catch(() => void state.unread.add(poleId));
					throw error;
				}
			})
		);
}

/** Installer et retirer : une à la fois, tous pôles confondus, et auditées. */
function createAdministration(
	context: { deps: BoardsDeps; state: State; send: Sender },
	lock: Lock,
	refresh: (poleIds: Iterable<string>) => Promise<void>
) {
	const { deps, state } = context;
	const { repository, audit } = deps;
	const inTurn = createInTurn(context, lock);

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
				() => inTurn(poleId, () => place(context, poleId, channel))
			);
			// Un changement survenu pendant l'envoi n'a pas trouvé ce tableau.
			if (outcome === 'installed') {
				void refresh([poleId]);
			}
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

/** D'abord les pôles à relire, puis les tableaux en échec dont le délai est passé. */
function createRetry(
	{ deps, state }: { deps: BoardsDeps; state: State },
	lock: Lock,
	refresh: (poleIds: Iterable<string>) => Promise<void>
) {
	return async (now: Date): Promise<void> => {
		await Promise.all(
			[...state.unread].map((poleId) =>
				// La base ne répond toujours pas : le pôle reste à relire.
				lock(poleId, () => reload(deps, state, poleId)).catch(() => undefined)
			)
		);
		const due = [...state.boards].filter(
			([, { retryAt }]) => retryAt !== undefined && retryAt <= now.getTime()
		);
		await refresh(due.map(([poleId]) => poleId));
	};
}

export function createBoards(deps: BoardsDeps): Boards {
	const state: State = { boards: new Map(), unread: new Set() };
	const lock = createLocks();
	const send = createSender(deps);
	const refresh = createRefresh(deps, state, lock, send);
	const refreshAll = (options?: { force: boolean }): Promise<void> => {
		if (options?.force) {
			for (const board of state.boards.values()) {
				board.force = true;
			}
		}
		return refresh(state.boards.keys());
	};

	return {
		...createAdministration({ deps, state, send }, lock, refresh),
		async start(guild) {
			state.guild = guild;
			await load(deps, state);
			void refreshAll();
		},
		refresh,
		refreshAll,
		retry: createRetry({ deps, state }, lock, refresh),
		poleOfChannel: (channelId) => poleOf(state, channelId),
		channelOfPole: (poleId) => state.boards.get(poleId)?.channelId
	};
}
