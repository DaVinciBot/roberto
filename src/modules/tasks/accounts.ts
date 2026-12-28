/*
 * Les comptes Discord et Notion associés, gardés en mémoire. La mémoire ne change
 * qu'après la confirmation de la base ; chaque action est auditée, échecs compris.
 * L'audit peut prendre environ 10 s : l'appelant diffère sa réponse avant.
 */

import type { AuditEntry, AuditLog } from '../../core/audit.js';
import type { Account, TasksRepository } from './repository.js';

export interface Accounts {
	load(): Promise<void>;
	notionIdOf(discordId: string): string | undefined;
	discordIdOf(notionId: string): string | undefined;
	link(actorId: string, account: Account): Promise<'linked' | 'alreadyLinked'>;
	/** Efface aussi les réglages personnels ; dit si un compte était associé. */
	unlink(actorId: string, discordId: string): Promise<boolean>;
}

interface AccountsDeps {
	readonly repository: TasksRepository['accounts'];
	readonly audit: AuditLog;
}

type Entry = Omit<AuditEntry, 'result'>;

export function createAccounts({ repository, audit }: AccountsDeps): Accounts {
	/** Identifiant Discord vers identifiant Notion. */
	let linked = new Map<string, string>();

	/** Un échec de la base est audité avant de remonter. */
	async function attempt<T>(entry: Entry, run: () => Promise<T>): Promise<T> {
		try {
			return await run();
		} catch (error) {
			await audit.record({ ...entry, result: 'failure' });
			throw error;
		}
	}

	const record = (entry: Entry, done: boolean): Promise<void> =>
		audit.record({ ...entry, result: done ? 'success' : 'failure' });

	return {
		async load() {
			const accounts = await repository.list();
			linked = new Map(accounts.map(({ discordId, notionId }) => [discordId, notionId]));
		},
		notionIdOf: (discordId) => linked.get(discordId),
		discordIdOf: (notionId) => [...linked].find(([, other]) => other === notionId)?.[0],

		async link(actorId, account) {
			const { discordId, notionId } = account;
			const entry = { actorId, action: 'account.link', target: discordId, details: { notionId } };
			const outcome = await attempt(entry, () => repository.link(account));
			if (outcome === 'linked') {
				linked.set(discordId, notionId);
			}
			await record(entry, outcome === 'linked');
			return outcome;
		},

		async unlink(actorId, discordId) {
			const notionId = linked.get(discordId);
			const entry = {
				actorId,
				action: 'account.unlink',
				target: discordId,
				...(notionId !== undefined && { details: { notionId } })
			};
			const removed = await attempt(entry, () => repository.unlink(discordId));
			linked.delete(discordId);
			await record(entry, removed);
			return removed;
		}
	};
}
