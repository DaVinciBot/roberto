/*
 * Remettre un message à une personne du bureau : en message privé, ou dans un salon en ne
 * mentionnant qu'elle. Des messages privés fermés sont signalés une fois dans le salon du pôle.
 */

import {
	DiscordAPIError,
	RESTJSONErrorCodes,
	userMention,
	type Guild,
	type GuildMember
} from 'discord.js';
import { createHash } from 'node:crypto';
import { DataError, describeError } from '../../core/errors.js';
import type { Translate } from '../../core/i18n.js';
import type { Logger } from '../../core/logger.js';
import { isAllowed, memberRoleIds } from '../../discord/access.js';
import type { Boards } from './boards.js';
import type { DestinationKey } from './domain/reminders.js';
import type { Task } from './domain/task.js';
import type { TasksRepository } from './repository.js';
import type { ReminderMessage } from './views/reminder.js';

export interface DeliveryDeps {
	readonly bureauRoleId: string;
	readonly repository: Pick<TasksRepository, 'dmFailures'>;
	readonly boards: Pick<Boards, 'channelOfPole'>;
	readonly logger: Logger;
	readonly t: Translate;
}

export interface Envelope {
	readonly guild: Guild;
	readonly member: GuildMember;
	readonly destination: DestinationKey;
	readonly message: ReminderMessage;
	readonly nonce: string;
	/** Pour trouver où signaler des messages privés fermés. */
	readonly tasks: readonly Task[];
}

/** Le même pour les mêmes parties : Discord ne crée pas deux messages d'un même « nonce ». */
export const nonceOf = (...parts: string[]): string =>
	createHash('sha256').update(parts.join('|')).digest('base64url').slice(0, 24);

const codeOf = (error: unknown): unknown =>
	error instanceof DiscordAPIError ? error.code : undefined;

async function sendToChannel(guild: Guild, channelId: string, payload: object): Promise<void> {
	const channel = await guild.channels.fetch(channelId);
	if (!channel?.isTextBased()) {
		throw new DataError('salon de rappel introuvable');
	}
	await channel.send(payload);
}

/** Sans titre, et une seule fois tant qu'aucun message privé n'est repassé. */
async function noticeClosed(deps: DeliveryDeps, envelope: Envelope): Promise<void> {
	const { repository, boards, logger, t } = deps;
	const { guild, member, tasks, nonce } = envelope;
	const channelId = tasks
		.map(({ poleIds: [first] }) => (first === undefined ? undefined : boards.channelOfPole(first)))
		.find((id) => id !== undefined);
	if (channelId === undefined) {
		logger.info('tâches : messages privés fermés, aucun tableau pour le signaler');
		return;
	}
	try {
		if (!(await repository.dmFailures.claimNotice(member.id))) {
			return;
		}
		await sendToChannel(guild, channelId, {
			content: t('tasks:reminder.closedDms', { member: userMention(member.id) }),
			allowedMentions: { users: [member.id] },
			nonce: nonceOf('messages fermés', nonce),
			enforceNonce: true
		});
	} catch (error) {
		// Le signalement reste à faire : la prochaine fois le tentera.
		await repository.dmFailures.clear(member.id).catch(() => undefined);
		const context = { userId: member.id, err: describeError(error) };
		logger.warn(context, 'tâches : messages privés fermés non signalés');
	}
}

export function createDelivery(deps: DeliveryDeps) {
	const { bureauRoleId, repository, logger } = deps;

	/** La personne, si elle a encore le rôle : lue auprès de Discord, pas du cache. */
	async function bureauMember(guild: Guild, id: string): Promise<GuildMember | undefined> {
		let member: GuildMember;
		try {
			member = await guild.members.fetch({ user: id, force: true });
		} catch (error) {
			const code = codeOf(error);
			const { UnknownMember, UnknownUser } = RESTJSONErrorCodes;
			if (code === UnknownMember || code === UnknownUser) {
				return undefined;
			}
			throw error;
		}
		const roles = { bureau: bureauRoleId };
		return isAllowed(memberRoleIds(member), { anyOf: ['bureau'] }, roles) ? member : undefined;
	}

	/** Des messages privés fermés ne sont pas un échec : rien ne sert de réessayer. */
	async function send(envelope: Envelope): Promise<void> {
		const { guild, member, destination, message, nonce } = envelope;
		const payload = { ...message, nonce, enforceNonce: true };
		if (destination !== 'dm') {
			await sendToChannel(guild, destination.slice('channel:'.length), payload);
			return;
		}
		try {
			await member.send(payload);
		} catch (error) {
			if (codeOf(error) !== RESTJSONErrorCodes.CannotSendMessagesToThisUser) {
				throw error;
			}
			await noticeClosed(deps, envelope);
			return;
		}
		await repository.dmFailures.clear(member.id).catch((error: unknown) => {
			const context = { userId: member.id, err: describeError(error) };
			logger.warn(context, 'tâches : signalement des messages privés non réarmé');
		});
	}

	return { bureauMember, send };
}

export type Delivery = ReturnType<typeof createDelivery>;
