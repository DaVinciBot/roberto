/*
 * Les tableaux des pôles : un message par pôle, dans un salon existant. Pour un même
 * tableau, une seule opération à la fois ; les tableaux sont indépendants.
 */

import type { Guild, TextChannel } from 'discord.js';
import { createAdministration, reload, type InstallResult } from './boardAdmin.js';
import { createPublisher, createSender, NOT_READ, type Sender } from './boardPublisher.js';
import {
	createLocks,
	createRendering,
	poleOf,
	type BoardsDeps,
	type Lock,
	type State
} from './boardState.js';
import { createWatch, type WatchDeps } from './watch.js';

export type { InstallResult } from './boardAdmin.js';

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
	/** Plus aucune publication ne commence ; finit avec celles en cours. */
	stop(): Promise<void>;
	poleOfChannel(channelId: string): string | undefined;
	channelOfPole(poleId: string): string | undefined;
}

/** Les demandes arrivées pendant une publication en donnent une seule ensuite. */
function createRefresh(deps: BoardsDeps, state: State, lock: Lock, send: Sender) {
	const publish = createPublisher(deps, state.boards, send);
	const render = createRendering(deps);
	const queued = new Map<string, Promise<void>>();
	const running = new Set<Promise<void>>();

	function one(poleId: string): Promise<void> {
		let next = queued.get(poleId);
		if (!next) {
			next = lock(poleId, async () => {
				queued.delete(poleId);
				if (state.guild && !state.closed) {
					await publish(state.guild, poleId, () => render(poleId));
				}
			});
			queued.set(poleId, next);
			running.add(next);
			const started = next;
			void started.finally(() => running.delete(started));
		}
		return next;
	}

	return {
		refresh: async (poleIds: Iterable<string>): Promise<void> => {
			await Promise.all([...poleIds].map(one));
		},
		stop: async (): Promise<void> => {
			state.closed = true;
			await Promise.all(running);
		}
	};
}

async function load({ repository }: BoardsDeps, state: State): Promise<void> {
	for (const { poleId, channelId, messageId } of await repository.list()) {
		state.boards.set(poleId, { channelId, messageId });
	}
}

/** Plus aucun tableau n'attend un nouvel essai, ni une relecture. */
const isSettled = ({ boards, unread }: State): boolean =>
	unread.size === 0 && [...boards.values()].every(({ retryAt }) => retryAt === undefined);

/** D'abord les pôles à relire, puis les tableaux en échec dont le délai est passé. */
function createRetry(
	{ deps, state }: { deps: BoardsDeps; state: State },
	lock: Lock,
	refresh: (poleIds: Iterable<string>) => Promise<void>
) {
	return async (now: Date): Promise<void> => {
		await Promise.all(
			[...state.unread].map((poleId) =>
				lock(poleId, () => reload(deps, state, poleId)).catch((error: unknown) => {
					// Le pôle reste à relire.
					deps.watch.failed(error, { message: NOT_READ, poleId });
				})
			)
		);
		const due = [...state.boards].filter(
			([, { retryAt }]) => retryAt !== undefined && retryAt <= now.getTime()
		);
		for (const [, board] of due) {
			board.scheduled = true;
		}
		await refresh(due.map(([poleId]) => poleId));
		if (isSettled(state)) {
			deps.watch.ended('tâches : tableaux de nouveau à jour');
		}
	};
}

export function createBoards(given: Omit<BoardsDeps, 'watch'> & WatchDeps): Boards {
	const deps: BoardsDeps = { ...given, watch: createWatch(given, 'tasks/publication') };
	const state: State = { boards: new Map(), unread: new Set() };
	const lock = createLocks();
	const send = createSender(deps);
	const { refresh, stop } = createRefresh(deps, state, lock, send);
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
			await load(deps, state);
			// Après la lecture : un démarrage raté ne publie rien.
			state.guild = guild;
			void refreshAll();
		},
		refresh,
		refreshAll,
		retry: createRetry({ deps, state }, lock, refresh),
		stop,
		poleOfChannel: (channelId) => poleOf(state, channelId),
		channelOfPole: (poleId) => state.boards.get(poleId)?.channelId
	};
}
