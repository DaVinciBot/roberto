/*
 * Le stockage des tâches en mémoire. Chaque appel peut être retenu, pour fixer l'ordre des
 * promesses, ou mis en échec. Un appel retenu répond avec l'état du moment où il est parti.
 */

import type { Task } from '../../src/modules/tasks/domain/task.js';
import type { Named, TaskStore } from '../../src/modules/tasks/store.js';

export type StoreMethod = keyof TaskStore;

export interface Held {
	release(): void;
}

/** Une promesse résolue à la demande. */
export function deferred(): Held & { promise: Promise<void> } {
	let release = (): void => undefined;
	const promise = new Promise<void>((resolve) => {
		release = resolve;
	});
	return { promise, release };
}

export function task(id: string, fields: Partial<Task> = {}): Task {
	return {
		id,
		url: `https://notion.invalid/${id}`,
		title: `Titre ${id}`,
		status: 'Pas commencée',
		assigneeIds: [],
		poleIds: [],
		subtaskIds: [],
		blockedByIds: [],
		...fields
	};
}

export function createMemoryStore(now: () => Date, initial: readonly Task[] = []) {
	const pages = new Map(initial.map((page) => [page.id, { page, changedAt: now() }]));
	const gates = new Map<StoreMethod, Promise<void>[]>();
	const failures = new Map<StoreMethod, Error[]>();
	const calls: { method: StoreMethod; args: unknown[] }[] = [];
	const directory: { poles: Named[]; members: Named[] } = { poles: [], members: [] };
	let count = 0;

	/** Note l'appel, calcule sa réponse, puis attend la barrière posée. */
	async function answer<T>(method: StoreMethod, args: unknown[], compute: () => T): Promise<T> {
		calls.push({ method, args });
		const failure = failures.get(method)?.shift();
		const gate = gates.get(method)?.shift();
		const result = failure === undefined ? compute() : undefined;
		await gate;
		if (failure !== undefined) {
			throw failure;
		}
		return result as T;
	}

	/** Une modification faite dans Notion, ou par une écriture. */
	function edit(id: string, fields: Partial<Task>): Task {
		const page = { ...(pages.get(id)?.page ?? task(id)), ...fields };
		pages.set(id, { page, changedAt: now() });
		return page;
	}

	const current = () => [...pages.values()].map(({ page }) => page);

	const store: TaskStore = {
		checkSchema: () => answer('checkSchema', [], () => []),
		listAll: () =>
			answer('listAll', [], () => current().filter((page) => page.status !== 'Archivée')),
		listChangedSince: (date) =>
			answer('listChangedSince', [date], () =>
				[...pages.values()].filter((entry) => entry.changedAt >= date).map(({ page }) => page)
			),
		get: (id) => answer('get', [id], () => pages.get(id)?.page),
		getDescription: (id) => answer('getDescription', [id], () => ''),
		create: (fields) =>
			answer('create', [fields], () => {
				const { title, assigneeIds, poleIds, priority, due } = fields;
				count += 1;
				return edit(`new-${String(count)}`, {
					title,
					assigneeIds,
					poleIds,
					...(priority && { priority }),
					...(due && { due: { start: due } })
				});
			}),
		update: (id, changes) =>
			answer('update', [id, changes], () => {
				const { due, priority, ...others } = changes;
				const next: { -readonly [K in keyof Task]: Task[K] } = { ...edit(id, others) };
				if (due === null) {
					delete next.due;
				} else if (due) {
					next.due = due;
				}
				if (priority === null) {
					delete next.priority;
				} else if (priority) {
					next.priority = priority;
				}
				pages.set(id, { page: next, changedAt: now() });
				return next;
			}),
		listPoles: () => answer('listPoles', [], () => [...directory.poles]),
		listMembers: () => answer('listMembers', [], () => [...directory.members])
	};

	return {
		...store,
		directory,
		calls,
		edit,
		/** Met la page à la corbeille. */
		trash: (id: string) => pages.delete(id),
		/** Retient la réponse du prochain appel, jusqu'à `release`. */
		hold(method: StoreMethod): Held {
			const { promise, release } = deferred();
			gates.set(method, [...(gates.get(method) ?? []), promise]);
			return { release };
		},
		/** Fait échouer le prochain appel. */
		fail(method: StoreMethod, error: Error): void {
			failures.set(method, [...(failures.get(method) ?? []), error]);
		},
		count: (method: StoreMethod) => calls.filter((call) => call.method === method).length
	};
}

export type MemoryStore = ReturnType<typeof createMemoryStore>;

/** Laisse finir tout ce qui n'attend ni barrière ni minuteur. */
export const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
