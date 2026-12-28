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
import type { Alerter } from '../../core/alerter.js';
import { describeError } from '../../core/errors.js';
import type { Logger } from '../../core/logger.js';
import { newReference } from '../../core/reference.js';
import type { Board, TasksRepository } from './repository.js';
import type { MessagePayload } from './views/board.js';

/** Un tableau enregistré, et ce que Discord en montre. */
export interface LiveBoard {
	channelId: string;
	messageId: string;
	/** Le contenu de la dernière publication réussie. */
	published?: string | undefined;
	/** Le manque d'accès a déjà été signalé. */
	alerted?: boolean;
}

export interface PublisherDeps {
	readonly repository: TasksRepository['boards'];
	readonly alerter: Alerter;
	readonly logger: Logger;
}

export const fingerprint = ({ embeds }: MessagePayload): string => JSON.stringify(embeds);

const codeOf = (error: unknown): unknown =>
	error instanceof DiscordAPIError ? error.code : undefined;

/** Un message envoyé mais non enregistré ne serait plus jamais tenu à jour : il est supprimé. */
export async function deleteQuietly(
	logger: Logger,
	channel: GuildTextBasedChannel,
	messageId: string
): Promise<void> {
	try {
		await channel.messages.delete(messageId);
	} catch (error) {
		const context = { channelId: channel.id, err: describeError(error) };
		logger.warn(context, 'tâches : message de tableau non supprimé');
	}
}

/** Envoie un tableau et l'enregistre, ou rien des deux. */
export async function sendBoard(
	{ repository, logger }: PublisherDeps,
	poleId: string,
	channel: GuildTextBasedChannel,
	payload: MessagePayload
): Promise<Board> {
	const message = await channel.send(payload);
	const board = { poleId, channelId: channel.id, messageId: message.id };
	try {
		await repository.save(board);
	} catch (error) {
		await deleteQuietly(logger, channel, message.id);
		throw error;
	}
	return board;
}

async function push(
	deps: PublisherDeps,
	channel: GuildTextBasedChannel,
	poleId: string,
	board: LiveBoard,
	payload: MessagePayload
): Promise<void> {
	try {
		await channel.messages.edit(board.messageId, payload);
	} catch (error) {
		if (codeOf(error) !== RESTJSONErrorCodes.UnknownMessage) {
			throw error;
		}
		const sent = await sendBoard(deps, poleId, channel, payload);
		board.messageId = sent.messageId;
	}
}

export function createPublisher(deps: PublisherDeps, boards: Map<string, LiveBoard>) {
	const { repository, alerter, logger } = deps;

	/** Sans audit : personne n'a agi. */
	async function drop(poleId: string, channelId: string): Promise<void> {
		await repository.remove(poleId);
		boards.delete(poleId);
		logger.info({ poleId, channelId }, 'tâches : salon disparu, tableau retiré');
	}

	async function failed(poleId: string, board: LiveBoard, error: unknown): Promise<void> {
		// L'état du message est incertain : la prochaine publication le réécrit.
		board.published = undefined;
		const code = codeOf(error);
		if (code === RESTJSONErrorCodes.UnknownChannel) {
			await drop(poleId, board.channelId);
			return;
		}
		const context = { poleId, channelId: board.channelId, err: describeError(error) };
		logger.warn(context, 'tâches : tableau non mis à jour');
		const denied =
			code === RESTJSONErrorCodes.MissingAccess || code === RESTJSONErrorCodes.MissingPermissions;
		if (denied && !board.alerted) {
			board.alerted = true;
			await alerter.alert({ source: 'tasks/tableau', error, reference: newReference() });
		}
	}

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
		try {
			// En mémoire tant que le salon existe.
			const channel = await guild.channels.fetch(board.channelId);
			if (!channel?.isTextBased()) {
				await drop(poleId, board.channelId);
				return;
			}
			const payload = render();
			if (!payload || fingerprint(payload) === board.published) {
				return;
			}
			await push(deps, channel, poleId, board, payload);
			board.published = fingerprint(payload);
			board.alerted = false;
		} catch (error) {
			await failed(poleId, board, error).catch((failure: unknown) => {
				const context = { poleId, err: describeError(failure) };
				logger.warn(context, 'tâches : échec du tableau non traité');
			});
		}
	}

	return publish;
}
