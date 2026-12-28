/* Ce que les tableaux et leur administration partagent : l'état, les files et le rendu. */

import type { Guild } from 'discord.js';
import type { AuditLog } from '../../core/audit.js';
import type { Translate } from '../../core/i18n.js';
import type { Accounts } from './accounts.js';
import type { LiveBoard, PublisherDeps } from './boardPublisher.js';
import type { TaskCache } from './cache.js';
import { dayOf } from './domain/dates.js';
import { renderBoard, type MessagePayload } from './views/board.js';

export type BoardsDeps = PublisherDeps & {
	readonly cache: Pick<TaskCache, 'all' | 'poles' | 'members' | 'stale' | 'updatedAt'>;
	readonly accounts: Pick<Accounts, 'discordIdOf'>;
	readonly audit: AuditLog;
	readonly now: () => Date;
	readonly t: Translate;
	readonly allowedCategoryIds: readonly string[];
	readonly bureauRoleId: string;
};

export interface State {
	/** Par pôle. */
	readonly boards: Map<string, LiveBoard>;
	/** Les pôles à relire : après un échec, la base n'a pas répondu non plus. */
	readonly unread: Set<string>;
	guild?: Guild;
	/** L'arrêt est demandé. */
	closed?: boolean;
}

/** Une file par clé ; un échec ne bloque pas la suite. */
export function createLocks() {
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

export type Lock = ReturnType<typeof createLocks>;

export function createRendering({ cache, accounts, now, t }: BoardsDeps) {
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

export const poleOf = ({ boards }: State, channelId: string): string | undefined =>
	[...boards].find(([, board]) => board.channelId === channelId)?.[0];
