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
import { DataError } from '../../core/errors.js';
import type { Translate } from '../../core/i18n.js';
import type { Logger } from '../../core/logger.js';
import { isAllowed, memberRoleIds } from '../../discord/access.js';
import type { Boards } from './boards.js';
import type { DestinationKey } from './domain/reminders.js';
import type { Task } from './domain/task.js';
import { isCertain } from './reminderErrors.js';
import type { TasksRepository } from './repository.js';
import type { ReminderMessage } from './views/reminder.js';
import type { Watch } from './watch.js';

export interface DeliveryDeps {
	readonly bureauRoleId: string;
	readonly repository: Pick<TasksRepository, 'dmFailures'>;
	readonly boards: Pick<Boards, 'channelOfPole'>;
	readonly logger: Logger;
	readonly t: Translate;
	/** Des messages privés fermés ne sont pas une panne ; ne pas pouvoir le signaler, si. */
	readonly watch: Pick<Watch, 'failed'>;
}

export interface Letter {
	readonly message: ReminderMessage;
	readonly nonce: string;
	/** Pour trouver où signaler des messages privés fermés. */
	readonly tasks: readonly Task[];
}

/** Poste dans une destination déjà ouverte : seul cet appel peut créer un message. */
export type Post = (letter: Letter) => Promise<void>;

interface Closed {
	readonly guild: Guild;
	readonly member: GuildMember;
}

/** Le même pour les mêmes parties : Discord ne crée pas deux messages d'un même « nonce ». */
export const nonceOf = (...parts: string[]): string =>
	createHash('sha256').update(parts.join('|')).digest('base64url').slice(0, 24);

const codeOf = (error: unknown): unknown =>
	error instanceof DiscordAPIError ? error.code : undefined;

async function textChannel(guild: Guild, channelId: string) {
	const channel = await guild.channels.fetch(channelId);
	if (!channel?.isTextBased()) {
		throw new DataError('salon de rappel introuvable', 'reminder_channel_unusable');
	}
	return channel;
}

const isClosedDm = (error: unknown): boolean =>
	codeOf(error) === RESTJSONErrorCodes.CannotSendMessagesToThisUser;

/** Sans titre, et une seule fois tant qu'aucun message privé n'est repassé. */
async function noticeClosed(
	deps: DeliveryDeps,
	{ guild, member }: Closed,
	{ tasks, nonce }: Letter
): Promise<void> {
	const { repository, boards, logger, t, watch } = deps;
	const channelId = tasks
		.map(({ poleIds: [first] }) => (first === undefined ? undefined : boards.channelOfPole(first)))
		.find((id) => id !== undefined);
	if (channelId === undefined) {
		logger.info('tâches : messages privés fermés, aucun tableau pour le signaler');
		return;
	}
	const warn = (error: unknown): void => {
		const message = 'tâches : messages privés fermés non signalés';
		watch.failed(error, { message, userId: member.id });
	};
	/** Le signalement reste à faire : la prochaine fois le tentera. */
	const release = () => repository.dmFailures.clear(member.id).catch(warn);
	let claimed = false;
	let channel;
	try {
		claimed = await repository.dmFailures.claimNotice(member.id);
		if (!claimed) {
			return;
		}
		channel = await textChannel(guild, channelId);
	} catch (error) {
		warn(error);
		// Sans marque prise ici, celle d'un signalement précédent reste.
		if (claimed) {
			await release();
		}
		return;
	}
	try {
		await channel.send({
			content: t('tasks:reminder.closedDms', { member: userMention(member.id) }),
			allowedMentions: { users: [member.id] },
			nonce: nonceOf('messages fermés', nonce),
			enforceNonce: true
		});
	} catch (error) {
		warn(error);
		// Peut-être arrivé : le reprendre le signalerait deux fois.
		if (isCertain(error)) {
			await release();
		}
	}
}

const payloadOf = ({ message, nonce }: Letter) => ({ ...message, nonce, enforceNonce: true });

/** Des messages privés fermés ne sont pas un échec : rien ne sert de réessayer. */
async function openDm(deps: DeliveryDeps, closed: Closed): Promise<Post> {
	const { member } = closed;
	let dm;
	try {
		dm = await member.createDM();
	} catch (error) {
		if (!isClosedDm(error)) {
			throw error;
		}
		return (letter) => noticeClosed(deps, closed, letter);
	}
	return async (letter) => {
		try {
			await dm.send(payloadOf(letter));
		} catch (error) {
			if (!isClosedDm(error)) {
				throw error;
			}
			await noticeClosed(deps, closed, letter);
			return;
		}
		await deps.repository.dmFailures.clear(member.id).catch((error: unknown) => {
			const message = 'tâches : signalement des messages privés non réarmé';
			deps.watch.failed(error, { message, userId: member.id });
		});
	};
}

/** La personne, si elle a encore le rôle : lue auprès de Discord, pas du cache. */
export async function findBureauMember(
	bureauRoleId: string,
	guild: Guild,
	id: string
): Promise<GuildMember | undefined> {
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

export function createDelivery(deps: DeliveryDeps) {
	/** Ouvre le salon ou le message privé, sans rien poster. */
	async function open(
		guild: Guild,
		member: GuildMember,
		destination: DestinationKey
	): Promise<Post> {
		if (destination === 'dm') {
			return openDm(deps, { guild, member });
		}
		const channel = await textChannel(guild, destination.slice('channel:'.length));
		return async (letter) => {
			await channel.send(payloadOf(letter));
		};
	}

	return {
		bureauMember: (guild: Guild, id: string) => findBureauMember(deps.bureauRoleId, guild, id),
		open
	};
}

export type Delivery = ReturnType<typeof createDelivery>;
