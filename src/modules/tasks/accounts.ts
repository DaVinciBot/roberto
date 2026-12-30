/*
 * Les comptes Discord et Notion associés, gardés en mémoire. La mémoire ne change
 * qu'après la confirmation de la base, et la relit après un refus ou un échec.
 * Chaque action est auditée, échecs compris.
 * L'audit peut prendre environ 10 s : l'appelant diffère sa réponse avant.
 */

import type { AuditEntry, AuditLog } from '../../core/audit.js';
import type { Account, TasksRepository } from './repository.js';
import { createWatch, type WatchDeps } from './watch.js';

export interface Accounts {
	load(): Promise<void>;
	notionIdOf(discordId: string): string | undefined;
	discordIdOf(notionId: string): string | undefined;
	link(actorId: string, account: Account): Promise<'linked' | 'alreadyLinked'>;
	/** Efface aussi les réglages personnels ; dit si un compte était associé. */
	unlink(actorId: string, discordId: string): Promise<boolean>;
}

type AccountsDeps = WatchDeps & {
	readonly repository: TasksRepository['accounts'];
	readonly audit: AuditLog;
	/** Appelé après chaque écriture, même ratée : les noms montrés ont pu changer. */
	readonly changed?: () => void;
};

type Entry = Omit<AuditEntry, 'result'>;

/** Une opération à la fois : des réponses dans le désordre fausseraient la carte. */
function createQueue() {
	let last: Promise<unknown> = Promise.resolve();
	return <T>(run: () => Promise<T>): Promise<T> => {
		const result = last.then(run);
		last = result.catch(() => undefined);
		return result;
	};
}

/** La carte et les écritures qui la tiennent à jour, chacune à son tour. */
function createLinks(deps: AccountsDeps) {
	const { repository } = deps;
	const watch = createWatch(deps, 'tasks/associations');
	/** Identifiant Discord vers identifiant Notion. */
	let linked = new Map<string, string>();
	const inTurn = createQueue();

	async function reload(): Promise<void> {
		const accounts = await repository.list();
		linked = new Map(accounts.map(({ discordId, notionId }) => [discordId, notionId]));
		watch.ended('tâches : comptes relus');
	}

	/** En cas d'échec, l'ancienne carte reste et le résultat de l'écriture aussi. */
	async function tryReload(): Promise<void> {
		try {
			await reload();
		} catch (error) {
			watch.failed(error, { message: 'tâches : comptes non relus, anciens gardés' });
		}
	}

	/** La réponse d'une écriture faite peut s'être perdue : seule la base le sait. */
	async function orReload<T>(write: () => Promise<T>): Promise<T> {
		try {
			return await write();
		} catch (error) {
			await tryReload();
			throw error;
		}
	}

	return {
		load: (): Promise<void> => inTurn(reload),
		notionIdOf: (discordId: string): string | undefined => linked.get(discordId),
		discordIdOf: (notionId: string): string | undefined =>
			[...linked].find(([, other]) => other === notionId)?.[0],
		link: (account: Account) =>
			inTurn(async () => {
				const outcome = await orReload(() => repository.link(account));
				if (outcome === 'linked') {
					linked.set(account.discordId, account.notionId);
				} else {
					await tryReload();
				}
				return outcome;
			}),
		/** `before` reçoit le compte Notion que l'on va retirer, quand il est connu. */
		unlink: (discordId: string, before: (notionId: string | undefined) => void) =>
			inTurn(async () => {
				before(linked.get(discordId));
				const removed = await orReload(() => repository.unlink(discordId));
				linked.delete(discordId);
				return removed;
			})
	};
}

export function createAccounts(deps: AccountsDeps): Accounts {
	const { audit, changed } = deps;
	const links = createLinks(deps);

	/** Un échec de la base est audité avant de remonter. */
	async function attempt<T>(entry: () => Entry, run: () => Promise<T>): Promise<T> {
		try {
			return await run();
		} catch (error) {
			await audit.record({ ...entry(), result: 'failure' });
			throw error;
		}
	}

	const record = (entry: Entry, done: boolean): Promise<void> =>
		audit.record({ ...entry, result: done ? 'success' : 'failure' });

	return {
		load: links.load,
		notionIdOf: links.notionIdOf,
		discordIdOf: links.discordIdOf,

		async link(actorId, account) {
			const { discordId, notionId } = account;
			const entry = { actorId, action: 'account.link', target: discordId, details: { notionId } };
			const outcome = await attempt(
				() => entry,
				() => links.link(account).finally(changed)
			);
			await record(entry, outcome === 'linked');
			return outcome;
		},

		async unlink(actorId, discordId) {
			let entry: Entry = { actorId, action: 'account.unlink', target: discordId };
			const removed = await attempt(
				() => entry,
				() =>
					links
						.unlink(discordId, (notionId) => {
							if (notionId !== undefined) {
								entry = { ...entry, details: { notionId } };
							}
						})
						.finally(changed)
			);
			await record(entry, removed);
			return removed;
		}
	};
}
