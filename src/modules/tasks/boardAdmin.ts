/*
 * Installer et retirer un tableau, et remettre la mémoire d'accord avec la base.
 * L'audit peut prendre environ 10 s : l'appelant diffère sa réponse avant.
 */

import {
	DiscordAPIError,
	PermissionFlagsBits,
	RESTJSONErrorCodes,
	type TextChannel
} from 'discord.js';
import type { AuditEntry } from '../../core/audit.js';
import { describeError } from '../../core/errors.js';
import type { PermissionName } from '../../core/permissions.js';
import { PERMISSION_BITS } from '../../discord/definitions.js';
import { deleteQuietly, fingerprint, type LiveBoard, type Sender } from './boardPublisher.js';
import { createRendering, poleOf, type BoardsDeps, type Lock, type State } from './boardState.js';

export type InstallResult =
	| 'installed'
	| 'categoryNotAllowed'
	| 'hiddenFromBureau'
	| 'channelTaken'
	| { missing: PermissionName[] };

export const BOARD_PERMISSIONS = ['ViewChannel', 'SendMessages', 'EmbedLinks'] as const;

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

/**
 * La réponse d'une écriture faite peut s'être perdue : seule la base le sait. Le message
 * qu'elle ne désigne plus est supprimé.
 */
export async function reload(deps: BoardsDeps, state: State, poleId: string): Promise<void> {
	const saved = (await deps.repository.list()).find((board) => board.poleId === poleId);
	const previous = state.boards.get(poleId);
	state.unread.delete(poleId);
	if (saved?.messageId === previous?.messageId) {
		return;
	}
	if (saved) {
		// Son message a pu être supprimé faute de réponse : essai échu d'office, à vérifier
		// dans le passage en cours.
		const { channelId, messageId } = saved;
		state.boards.set(poleId, { channelId, messageId, retryAt: 0 });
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
export function createAdministration(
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
