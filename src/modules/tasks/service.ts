/*
 * Les actions faites depuis Discord : écrire dans Notion, mettre le cache à jour, auditer.
 * L'audit peut prendre environ 10 s : l'appelant diffère sa réponse avant.
 */

import type { AuditEntry, AuditLog } from '../../core/audit.js';
import type { Logger } from '../../core/logger.js';
import type { TaskCache } from './cache.js';
import { effectiveChanges } from './domain/changes.js';
import type { Status, Task } from './domain/task.js';
import { createListeners } from './listeners.js';
import type { NewTask, TaskChanges, TaskStore } from './store.js';

/** La tâche n'existe plus, ou ne se lit plus. */
export class TaskGoneError extends Error {
	override readonly name = 'TaskGoneError';
}

export interface TaskService {
	create(actorId: string, task: NewTask): Promise<Task>;
	update(actorId: string, id: string, changes: TaskChanges): Promise<Task>;
	changeStatus(actorId: string, id: string, status: Status): Promise<Task>;
	/** Les nouveaux assignés seulement. */
	onAssigned(listener: (task: Task, notionIds: readonly string[], actorId: string) => void): void;
}

interface ServiceDeps {
	readonly store: TaskStore;
	readonly cache: TaskCache;
	readonly audit: AuditLog;
	readonly logger: Logger;
}

/** Une file par tâche, oubliée dès qu'elle est vide ; les tâches entre elles restent parallèles. */
function createTurns() {
	const tails = new Map<string, Promise<void>>();
	return function inTurn<T>(id: string, run: () => Promise<T>): Promise<T> {
		const result = (tails.get(id) ?? Promise.resolve()).then(run);
		const forget = (): void => {
			if (tails.get(id) === tail) {
				tails.delete(id);
			}
		};
		const tail: Promise<void> = result.then(forget, forget);
		tails.set(id, tail);
		return result;
	};
}

/** Le résultat d'une action, et l'audit qu'il reste à écrire hors de la file. */
type Outcome = { readonly entry?: AuditEntry } & (
	{ readonly task: Task } | { readonly error: unknown }
);

interface Write {
	readonly entry: Pick<AuditEntry, 'actorId' | 'action' | 'target' | 'details'>;
	/** Les assignés d'avant, quand l'écriture les change. */
	readonly assignedBefore: readonly string[] | undefined;
	readonly run: () => Promise<Task>;
}

/** Les noms des champs remplis, jamais leur valeur. */
const filled = (task: NewTask): string[] =>
	Object.entries(task)
		.filter(([, value]) => value !== undefined && String(value) !== '')
		.map(([field]) => field);

/** Écrit l'audit, puis rend la tâche ou relance l'erreur. */
async function audited(audit: AuditLog, outcome: Outcome): Promise<Task> {
	if (outcome.entry) {
		await audit.record(outcome.entry);
	}
	if ('error' in outcome) {
		throw outcome.error;
	}
	return outcome.task;
}

function createWriter({ store, cache, audit, logger }: ServiceDeps) {
	const assigned = createListeners<[Task, readonly string[], string]>(
		logger,
		'tâches : abonné aux assignations en échec'
	);
	const inTurn = createTurns();

	/** Écrit et met le cache à jour ; l'audit reste à faire. */
	async function write({ entry, assignedBefore, run }: Write): Promise<Outcome> {
		let task: Task;
		try {
			task = await run();
		} catch (error) {
			// Écriture ambiguë (TransientError mais appliquée) : la relecture la montrera,
			// sans prévenir les nouveaux assignés.
			return { error, entry: { ...entry, result: 'failure' } };
		}
		cache.put(task);
		if (assignedBefore) {
			const added = task.assigneeIds.filter((id) => !assignedBefore.includes(id));
			if (added.length > 0) {
				assigned.emit(task, added, entry.actorId);
			}
		}
		return { task, entry: { ...entry, target: task.id, result: 'success' } };
	}

	/** Relit la tâche avant d'écrire : le cache peut avoir une minute de retard. */
	async function current(id: string): Promise<Task> {
		const task = await store.get(id);
		if (!task) {
			cache.remove(id);
			throw new TaskGoneError('tâche disparue');
		}
		return task;
	}

	/** Sans effet, rien n'est mis au cache : la tâche relue peut déjà être dépassée. */
	async function change(
		entry: Pick<AuditEntry, 'actorId' | 'action'>,
		id: string,
		changes: TaskChanges,
		details: (changed: TaskChanges) => Record<string, string | string[]>
	): Promise<Outcome> {
		const before = await current(id);
		const changed = effectiveChanges(before, changes);
		if (Object.keys(changed).length === 0) {
			return { task: before };
		}
		return write({
			entry: { ...entry, target: id, details: details(changed) },
			assignedBefore: changed.assigneeIds && before.assigneeIds,
			run: () => store.update(id, changed)
		});
	}

	return {
		create: async (request: Write): Promise<Task> => audited(audit, await write(request)),
		/** `get`, `update` et cache passent dans la file de la tâche, pas l'audit. */
		change: async (...[entry, id, changes, details]: Parameters<typeof change>): Promise<Task> =>
			audited(audit, await inTurn(id, () => change(entry, id, changes, details))),
		onAssigned: assigned.add
	};
}

export function createTaskService(deps: ServiceDeps): TaskService {
	const { create, change, onAssigned } = createWriter(deps);
	return {
		create: (actorId, task) =>
			create({
				entry: { actorId, action: 'task.create', details: { fields: filled(task) } },
				assignedBefore: [],
				run: () => deps.store.create(task)
			}),
		update: (actorId, id, changes) =>
			change({ actorId, action: 'task.update' }, id, changes, (changed) => ({
				fields: Object.keys(changed),
				...(changed.status && { status: changed.status })
			})),
		changeStatus: (actorId, id, status) =>
			change({ actorId, action: 'task.status' }, id, { status }, () => ({ status })),
		onAssigned
	};
}
