import { DataError } from '../../src/core/errors.js';
import { DEFAULT_SETTINGS, type MemberSettings } from '../../src/modules/tasks/domain/settings.js';
import type { Day } from '../../src/modules/tasks/domain/task.js';
import type { Account, Board, TasksRepository } from '../../src/modules/tasks/repository.js';

interface State {
	accounts: Map<string, { notionId: string; leftOn: Day | null }>;
	boards: Map<string, Board>;
	members: Map<string, MemberSettings>;
	noticed: Set<string>;
	/** Clé : membre, jour et destination. */
	reminders: Map<string, { discordId: string; day: Day; sent: boolean }>;
	completions: Map<string, Day>;
}

const DESTINATION = /^(dm|channel:\d+)$/;
const byKey = <T>([a]: [string, T], [b]: [string, T]): number => a.localeCompare(b);

function memoryAccounts(state: State): TasksRepository['accounts'] {
	const { accounts, members, noticed, reminders } = state;
	return {
		list: () =>
			Promise.resolve(
				[...accounts]
					.sort(byKey)
					.map(([discordId, { notionId }]): Account => ({ discordId, notionId }))
			),
		link({ discordId, notionId }) {
			const taken = [...accounts.values()].some((account) => account.notionId === notionId);
			if (taken || accounts.has(discordId)) {
				return Promise.resolve('alreadyLinked');
			}
			accounts.set(discordId, { notionId, leftOn: null });
			return Promise.resolve('linked');
		},
		unlink(discordId) {
			members.delete(discordId);
			noticed.delete(discordId);
			return Promise.resolve(accounts.delete(discordId));
		},
		markLeft(discordId, day) {
			const account = accounts.get(discordId);
			if (account && (day === null || account.leftOn === null)) {
				account.leftOn = day;
			}
			return Promise.resolve();
		},
		purgeLeftBefore(day, spare = []) {
			const gone = [...accounts]
				.filter(([, { leftOn }]) => leftOn !== null && leftOn < day)
				.map(([discordId]) => discordId)
				.filter((discordId) => !spare.includes(discordId));
			for (const discordId of gone) {
				accounts.delete(discordId);
				members.delete(discordId);
				noticed.delete(discordId);
				for (const [key, reminder] of reminders) {
					if (reminder.discordId === discordId) {
						reminders.delete(key);
					}
				}
			}
			return Promise.resolve(gone.length);
		}
	};
}

function memoryBoards({ boards }: State): TasksRepository['boards'] {
	return {
		list: () => Promise.resolve([...boards].sort(byKey).map(([, board]) => ({ ...board }))),
		save(board) {
			const taken = [...boards.values()].some(
				(other) => other.channelId === board.channelId && other.poleId !== board.poleId
			);
			if (taken) {
				return Promise.reject(new DataError('salon déjà pris', '23505'));
			}
			boards.set(board.poleId, { ...board });
			return Promise.resolve();
		},
		remove(poleId) {
			boards.delete(poleId);
			return Promise.resolve();
		}
	};
}

function memorySettings({ accounts, members, noticed }: State): TasksRepository['settings'] {
	let bureau = DEFAULT_SETTINGS;
	return {
		bureau: () => Promise.resolve(structuredClone(bureau)),
		saveBureau(settings) {
			bureau = structuredClone(settings);
			return Promise.resolve();
		},
		member(discordId) {
			const own = members.get(discordId);
			return Promise.resolve(own && structuredClone(own));
		},
		saveMember(discordId, settings) {
			if (settings === null || Object.keys(settings).length === 0) {
				members.delete(discordId);
			} else {
				members.set(discordId, structuredClone(settings));
			}
			return Promise.resolve();
		},
		purgeOrphans() {
			const orphans = [...new Set([...members.keys(), ...noticed])].filter(
				(discordId) => !accounts.has(discordId)
			);
			for (const discordId of orphans) {
				members.delete(discordId);
				noticed.delete(discordId);
			}
			return Promise.resolve(orphans.length);
		}
	};
}

function memoryReminders({ reminders }: State): TasksRepository['reminders'] {
	const keyOf = (...parts: string[]) => parts.join('|');
	return {
		wasSent: (discordId, day, destination) =>
			Promise.resolve(reminders.get(keyOf(discordId, day, destination))?.sent ?? false),
		record(discordId, day, destination, result) {
			if (!DESTINATION.test(destination)) {
				return Promise.reject(new DataError('destination refusée', '23514'));
			}
			const key = keyOf(discordId, day, destination);
			reminders.set(key, { discordId, day, sent: result === 'sent' });
			return Promise.resolve();
		},
		purgeBefore(day) {
			for (const [key, reminder] of reminders) {
				if (reminder.day < day) {
					reminders.delete(key);
				}
			}
			return Promise.resolve();
		}
	};
}

function memoryDmFailures({ noticed }: State): TasksRepository['dmFailures'] {
	return {
		claimNotice(discordId) {
			const first = !noticed.has(discordId);
			noticed.add(discordId);
			return Promise.resolve(first);
		},
		clear(discordId) {
			noticed.delete(discordId);
			return Promise.resolve();
		}
	};
}

function memoryCompletions({ completions }: State): TasksRepository['completions'] {
	return {
		seen(taskId, day) {
			if (!completions.has(taskId)) {
				completions.set(taskId, day);
			}
			return Promise.resolve();
		},
		forget(taskId) {
			completions.delete(taskId);
			return Promise.resolve();
		},
		dueBefore: (day) =>
			Promise.resolve(
				[...completions]
					.filter(([, doneOn]) => doneOn < day)
					.map(([taskId]) => taskId)
					.sort((a, b) => a.localeCompare(b))
			)
	};
}

/** Le dépôt du module, en mémoire : même interface et même comportement que la base. */
export function createMemoryRepository(): TasksRepository {
	const state: State = {
		accounts: new Map(),
		boards: new Map(),
		members: new Map(),
		noticed: new Set(),
		reminders: new Map(),
		completions: new Map()
	};
	return {
		accounts: memoryAccounts(state),
		boards: memoryBoards(state),
		settings: memorySettings(state),
		reminders: memoryReminders(state),
		dmFailures: memoryDmFailures(state),
		completions: memoryCompletions(state)
	};
}
