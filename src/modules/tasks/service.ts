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

function createWriter({ store, cache, audit, logger }: ServiceDeps) {
	const assigned = createListeners<[Task, readonly string[], string]>(
		logger,
		'tâches : abonné aux assignations en échec'
	);

	async function write({ entry, assignedBefore, run }: Write): Promise<Task> {
		let task: Task;
		try {
			task = await run();
		} catch (error) {
			await audit.record({ ...entry, result: 'failure' });
			throw error;
		}
		cache.put(task);
		if (assignedBefore) {
			const added = task.assigneeIds.filter((id) => !assignedBefore.includes(id));
			if (added.length > 0) {
				assigned.emit(task, added, entry.actorId);
			}
		}
		await audit.record({ ...entry, target: task.id, result: 'success' });
		return task;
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

	async function change(
		entry: Pick<AuditEntry, 'actorId' | 'action'>,
		id: string,
		changes: TaskChanges,
		details: (changed: TaskChanges) => Record<string, string | string[]>
	): Promise<Task> {
		const before = await current(id);
		const changed = effectiveChanges(before, changes);
		if (Object.keys(changed).length === 0) {
			cache.put(before);
			return before;
		}
		return write({
			entry: { ...entry, target: id, details: details(changed) },
			assignedBefore: changed.assigneeIds && before.assigneeIds,
			run: () => store.update(id, changed)
		});
	}

	return { write, change, onAssigned: assigned.add };
}

export function createTaskService(deps: ServiceDeps): TaskService {
	const { write, change, onAssigned } = createWriter(deps);
	return {
		create: (actorId, task) =>
			write({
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
