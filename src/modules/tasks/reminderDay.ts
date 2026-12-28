/*
 * Ce que le jour sait de chaque personne : ses réglages, lus une fois jusqu'à ce qu'elle les
 * change, et l'heure du passage qui a tout réglé. Un redémarrage l'oublie.
 */

import type { MemberSettings } from './domain/settings.js';
import type { Account, TasksRepository } from './repository.js';

interface Known {
	readonly notionId: string;
	readonly own: MemberSettings;
}

export function createDayMemory(settings: Pick<TasksRepository['settings'], 'member'>) {
	const known = new Map<string, Known>();
	/** Par personne, l'heure du passage terminé. */
	const passed = new Map<string, number>();
	/** Les changements survenus pendant une lecture la rendent caduque. */
	let changes = 0;

	function forget(discordId: string): void {
		changes += 1;
		known.delete(discordId);
	}

	return {
		forget,
		async own({ discordId, notionId }: Account): Promise<MemberSettings> {
			const kept = known.get(discordId);
			if (kept?.notionId === notionId) {
				return kept.own;
			}
			const before = changes;
			const own = (await settings.member(discordId)) ?? {};
			if (before === changes) {
				known.set(discordId, { notionId, own });
			}
			return own;
		},
		/** Vrai si le passage de cette heure, ou d'une plus tardive, est fait. */
		isPassed: (discordId: string, hour: number): boolean => hour <= (passed.get(discordId) ?? -1),
		pass: (discordId: string, hour: number): void => void passed.set(discordId, hour),
		/** Oublie qui n'est plus associé. */
		keep(accounts: readonly Account[]): void {
			const linked = new Set(accounts.map(({ discordId }) => discordId));
			for (const discordId of [...known.keys(), ...passed.keys()]) {
				if (!linked.has(discordId)) {
					forget(discordId);
					passed.delete(discordId);
				}
			}
		},
		reset(): void {
			known.clear();
			passed.clear();
		}
	};
}

export type DayMemory = ReturnType<typeof createDayMemory>;
