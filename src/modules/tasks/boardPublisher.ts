/*
 * La publication des tableaux enregistrés : modifier le message, le republier s'il a
 * disparu, retirer le tableau d'un salon disparu. Ne rejette jamais.
 */

import {
	DiscordAPIError,
	RESTJSONErrorCodes,
	type Guild,
	type GuildTextBasedChannel
} from 'discord.js';
import { randomBytes } from 'node:crypto';
import type { Logger } from '../../core/logger.js';
import type { Board, TasksRepository } from './repository.js';
import type { MessagePayload } from './views/board.js';
import type { Watch } from './watch.js';

/** Un tableau enregistré, et ce que Discord en montre. */
export interface LiveBoard {
	channelId: string;
	messageId: string;
	/** Le contenu de la dernière publication réussie. */
	published?: string | undefined;
	/** Après un échec : l'instant à partir duquel réessayer. */
	retryAt?: number | undefined;
	/** Les échecs depuis la dernière réussite : ils espacent les essais. */
	failures?: number | undefined;
	/** La prochaine publication est un essai programmé : son échec espace les suivants. */
	scheduled?: boolean;
	/** Avant cet instant, rien n'est publié, même après un changement. */
	holdUntil?: number | undefined;
	/** Publier même un contenu inchangé : le message a pu être supprimé à la main. */
	force?: boolean;
}

export interface PublisherDeps {
	readonly repository: TasksRepository['boards'];
	readonly logger: Logger;
	readonly now: () => Date;
	/** Une panne dure tant qu'un tableau attend un nouvel essai. */
	readonly watch: Watch;
}

/**
 * L'attente la plus longue. Sans accès, seul un réglage sur le serveur répare. Une
 * republication non enregistrée est supprimée : la refaire signale le salon à chaque fois.
 */
const LONG_DELAY_MS = 900_000;

/** La minute suivante, puis 2, 4 et 8 minutes, puis l'attente la plus longue. */
const backoff = (failures: number): number =>
	failures > 1 ? Math.min(2 ** (failures - 1) * 60_000, LONG_DELAY_MS) : 0;

export const NOT_DELETED = 'tâches : message de tableau non supprimé';
export const NOT_READ = 'tâches : tableau non relu';
const NOT_UPDATED = 'tâches : tableau non mis à jour';

export const fingerprint = ({ embeds }: MessagePayload): string => JSON.stringify(embeds);

const codeOf = (error: unknown): unknown =>
	error instanceof DiscordAPIError ? error.code : undefined;

/** Un message déjà disparu n'est pas un échec. */
export async function deleteQuietly(
	watch: Watch,
	channel: GuildTextBasedChannel,
	messageId: string
): Promise<void> {
	try {
		await channel.messages.delete(messageId);
	} catch (error) {
		const code = codeOf(error);
		if (code === RESTJSONErrorCodes.UnknownMessage || code === RESTJSONErrorCodes.UnknownChannel) {
			return;
		}
		watch.failed(error, { message: NOT_DELETED, channelId: channel.id });
	}
}

export interface SentBoard {
	readonly board: Board;
	/** Faux si le message peut montrer un contenu plus ancien. */
	readonly fresh: boolean;
}

/**
 * Envoie un tableau et l'enregistre, ou rien des deux. `@discordjs/rest` renvoie un envoi
 * resté sans réponse : un « nonce » imposé évite à Discord d'en créer deux messages. Après un
 * échec incertain, l'essai suivant dans le même salon reprend le même.
 */
export function createSender({ repository, watch }: PublisherDeps) {
	/** Par pôle, l'envoi dont le sort est inconnu. */
	const unsure = new Map<string, { channelId: string; nonce: string }>();

	async function post(poleId: string, channel: GuildTextBasedChannel, payload: MessagePayload) {
		const pending = unsure.get(poleId);
		const again = pending?.channelId === channel.id ? pending.nonce : undefined;
		// 24 caractères : Discord en accepte 25.
		const nonce = again ?? randomBytes(12).toString('hex');
		unsure.set(poleId, { channelId: channel.id, nonce });
		try {
			const message = await channel.send({ ...payload, nonce, enforceNonce: true });
			unsure.delete(poleId);
			return { id: message.id, reused: again !== undefined };
		} catch (error) {
			// Un refus de Discord est certain : aucun message n'existe.
			if (error instanceof DiscordAPIError) {
				unsure.delete(poleId);
			}
			throw error;
		}
	}

	/** Discord a pu rendre le message du premier essai, avec son contenu d'alors. */
	async function rewrite(
		channel: GuildTextBasedChannel,
		messageId: string,
		payload: MessagePayload
	): Promise<boolean> {
		try {
			await channel.messages.edit(messageId, payload);
			return true;
		} catch (error) {
			watch.failed(error, { message: NOT_UPDATED, channelId: channel.id });
			return false;
		}
	}

	return async (
		poleId: string,
		channel: GuildTextBasedChannel,
		payload: MessagePayload,
		/** Appelé quand le message envoyé n'a pas pu être enregistré. */
		unsaved?: () => void
	): Promise<SentBoard> => {
		const { id, reused } = await post(poleId, channel, payload);
		const board = { poleId, channelId: channel.id, messageId: id };
		try {
			await repository.save(board);
		} catch (error) {
			await deleteQuietly(watch, channel, id);
			unsaved?.();
			throw error;
		}
		return { board, fresh: !reused || (await rewrite(channel, id, payload)) };
	};
}

export type Sender = ReturnType<typeof createSender>;

/** Modifie le message, ou le republie s'il a disparu ; dit si le contenu est à jour. */
async function push(
	send: Sender,
	channel: GuildTextBasedChannel,
	poleId: string,
	board: LiveBoard,
	payload: MessagePayload,
	unsaved: () => void
): Promise<boolean> {
	try {
		await channel.messages.edit(board.messageId, payload);
		return true;
	} catch (error) {
		if (codeOf(error) !== RESTJSONErrorCodes.UnknownMessage) {
			throw error;
		}
		const sent = await send(poleId, channel, payload, unsaved);
		board.messageId = sent.board.messageId;
		return sent.fresh;
	}
}

/** Ce qu'un échec change au tableau : le retrait, ou la date du prochain essai. */
function createFailures(
	{ repository, logger, now, watch }: PublisherDeps,
	boards: Map<string, LiveBoard>
) {
	/** Sans audit : personne n'a agi. */
	async function drop(poleId: string, channelId: string): Promise<void> {
		await repository.remove(poleId);
		boards.delete(poleId);
		logger.info({ poleId, channelId }, 'tâches : salon disparu, tableau retiré');
	}

	/** Un échec dû à un changement ne compte pas, et ne repousse pas l'essai prévu. */
	function plan(board: LiveBoard, denied: boolean, scheduled: boolean): void {
		if (scheduled) {
			board.failures = (board.failures ?? 0) + 1;
		}
		const wait = denied ? LONG_DELAY_MS : backoff((board.failures ?? 0) + 1);
		const next = now().getTime() + wait;
		const planned = scheduled ? next : (board.retryAt ?? next);
		board.retryAt = Math.max(planned, board.holdUntil ?? 0);
	}

	async function failed(
		{ poleId, board, scheduled }: { poleId: string; board: LiveBoard; scheduled: boolean },
		error: unknown
	): Promise<void> {
		// L'état du message est incertain : la prochaine publication le réécrit.
		board.published = undefined;
		const code = codeOf(error);
		const denied =
			code === RESTJSONErrorCodes.MissingAccess || code === RESTJSONErrorCodes.MissingPermissions;
		// Noté avant tout : le retrait d'un salon disparu peut lui aussi échouer.
		plan(board, denied, scheduled);
		if (code === RESTJSONErrorCodes.UnknownChannel) {
			await drop(poleId, board.channelId);
			return;
		}
		watch.failed(error, { message: NOT_UPDATED, poleId, channelId: board.channelId });
	}

	return { drop, failed };
}

export function createPublisher(deps: PublisherDeps, boards: Map<string, LiveBoard>, send: Sender) {
	const { now, watch } = deps;
	const { drop, failed } = createFailures(deps, boards);

	/** `render` rend rien quand le pôle n'est pas connu : le message reste tel quel. */
	async function publish(
		guild: Guild,
		poleId: string,
		render: () => MessagePayload | undefined
	): Promise<void> {
		const board = boards.get(poleId);
		if (!board) {
			return;
		}
		const scheduled = board.scheduled === true;
		board.scheduled = false;
		if ((board.holdUntil ?? 0) > now().getTime()) {
			return;
		}
		try {
			// En mémoire tant que le salon existe.
			const channel = await guild.channels.fetch(board.channelId);
			if (!channel?.isTextBased()) {
				await drop(poleId, board.channelId);
				return;
			}
			const payload = render();
			if (!payload || (!board.force && fingerprint(payload) === board.published)) {
				return;
			}
			board.force = false;
			const fresh = await push(send, channel, poleId, board, payload, () => {
				board.holdUntil = now().getTime() + LONG_DELAY_MS;
			});
			board.published = fresh ? fingerprint(payload) : undefined;
			board.retryAt = fresh ? undefined : now().getTime();
			board.failures = undefined;
			board.holdUntil = undefined;
		} catch (error) {
			await failed({ poleId, board, scheduled }, error).catch((failure: unknown) => {
				watch.failed(failure, { message: 'tâches : échec du tableau non traité', poleId });
			});
		}
	}

	return publish;
}
