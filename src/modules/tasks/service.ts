/*
 * Les actions faites depuis Discord : écrire dans Notion, mettre le cache à jour, auditer.
 * L'audit peut prendre environ 10 s : l'appelant diffère sa réponse avant.
 */

import type { AuditEntry, AuditLog } from '../../core/audit.js';
import { DataError, describeError } from '../../core/errors.js';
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

/** Les changements, ou de quoi les calculer sur la tâche relue juste avant d'écrire. */
export type Revision = TaskChanges | ((current: Task) => TaskChanges);

export interface TaskService {
	create(actorId: string, task: NewTask): Promise<Task>;
	update(actorId: string, id: string, changes: Revision): Promise<Task>;
	/** `onlyIf` juge la tâche relue : s'il refuse, rien n'est écrit. */
	changeStatus(
		actorId: string,
		id: string,
		status: Status,
		onlyIf?: (current: Task) => boolean
	): Promise<Task>;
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

/** Le code de la `DataError` de `TaskStore.create` quand la page existe malgré tout. */
export const CREATED_UNREADABLE = 'created_unreadable';

/** Une écriture faite dont la relecture a échoué est une réussite, avec sa page. */
function failureEntry(entry: Write['entry'], error: unknown): AuditEntry {
	if (!(error instanceof DataError && error.code === CREATED_UNREADABLE)) {
		return { ...entry, result: 'failure' };
	}
	const pageId = 'pageId' in error ? error.pageId : undefined;
	return { ...entry, ...(typeof pageId === 'string' && { target: pageId }), result: 'success' };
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

/**
 * Range au cache la réponse d'une requête. `known` est l'entrée à son départ : si une lecture
 * l'a changée depuis, la réponse est peut-être dépassée et la tâche est relue, une seule fois.
 */
function createReader({ store, cache, logger }: ServiceDeps) {
	async function keep(
		id: string,
		known: Task | undefined,
		answer: Task | undefined
	): Promise<Task | undefined> {
		const latest = cache.get(id) === known ? answer : await store.get(id);
		if (latest) {
			cache.put(latest);
		} else {
			cache.remove(id);
		}
		return latest;
	}

	/** Relit la tâche avant d'écrire : le cache peut avoir une minute de retard. */
	async function current(id: string): Promise<Task> {
		const known = cache.get(id);
		const task = (await store.get(id)) ?? (await keep(id, known, undefined));
		if (!task) {
			throw new TaskGoneError('tâche disparue');
		}
		return task;
	}

	/**
	 * Après un refus, le cache reprend la tâche relue : sinon la question suivante
	 * repartirait de l'ancien état, et serait refusée à son tour.
	 */
	async function refreshed(id: string, known: Task | undefined, read: Task): Promise<Task> {
		try {
			return (await keep(id, known, read)) ?? read;
		} catch (error) {
			logger.warn({ err: describeError(error) }, 'tâches : relecture après un refus en échec');
			return read;
		}
	}

	return { keep, current, refreshed };
}

/** Après une création faite mais illisible. */
function createRereader(
	{ store, cache, logger }: ServiceDeps,
	keep: ReturnType<typeof createReader>['keep'],
	emit: (task: Task, notionIds: readonly string[], actorId: string) => void
) {
	/**
	 * La page existe : une seconde lecture, sans retarder la réponse, prévient ses assignés.
	 * Au mieux : si elle échoue aussi, ils ne le sont pas.
	 */
	async function reread(error: unknown, actorId: string): Promise<void> {
		if (!(error instanceof DataError && error.code === CREATED_UNREADABLE)) {
			return;
		}
		const cause = describeError('cause' in error ? error.cause : error);
		logger.warn({ err: cause }, 'tâches : tâche créée mais illisible');
		const pageId = 'pageId' in error ? error.pageId : undefined;
		if (typeof pageId !== 'string') {
			return;
		}
		try {
			const known = cache.get(pageId);
			const found = await store.get(pageId);
			const task = found && (await keep(pageId, known, found));
			if (task && task.assigneeIds.length > 0) {
				emit(task, task.assigneeIds, actorId);
			}
		} catch (failure) {
			logger.warn({ err: describeError(failure) }, 'tâches : tâche illisible non relue');
		}
	}

	return reread;
}

function createWriter(deps: ServiceDeps) {
	const { store, cache, audit, logger } = deps;
	const { keep, current, refreshed } = createReader(deps);
	const assigned = createListeners<[Task, readonly string[], string]>(
		logger,
		'tâches : abonné aux assignations en échec'
	);
	const inTurn = createTurns();

	/** Écrit et met le cache à jour ; l'audit reste à faire. */
	async function write({ entry, assignedBefore, run }: Write): Promise<Outcome> {
		const known = entry.target === undefined ? undefined : cache.get(entry.target);
		let task: Task;
		try {
			task = await run();
		} catch (error) {
			// Écriture ambiguë (TransientError mais appliquée) : la relecture la montrera,
			// sans prévenir les nouveaux assignés.
			void createRereader(deps, keep, assigned.emit)(error, entry.actorId);
			return { error, entry: failureEntry(entry, error) };
		}
		let latest = task;
		try {
			latest = (await keep(task.id, known, task)) ?? task;
		} catch (error) {
			// L'action a réussi : l'état relu reste, la lecture suivante tranchera.
			logger.warn({ err: describeError(error) }, 'tâches : relecture après écriture en échec');
		}
		if (assignedBefore) {
			const added = task.assigneeIds.filter((id) => !assignedBefore.includes(id));
			if (added.length > 0) {
				assigned.emit(task, added, entry.actorId);
			}
		}
		return { task: latest, entry: { ...entry, target: task.id, result: 'success' } };
	}

	/**
	 * Sans effet, rien n'est mis au cache : la tâche relue peut déjà être dépassée. Une
	 * révision qui ne rend rien refuse : la tâche relue est alors rangée, comme après une
	 * écriture.
	 */
	async function change(
		entry: Pick<AuditEntry, 'actorId' | 'action'>,
		id: string,
		revision: Revision | ((current: Task) => TaskChanges | undefined),
		details: (changed: TaskChanges) => Record<string, string | string[]>
	): Promise<Outcome> {
		const known = cache.get(id);
		const before = await current(id);
		const changes = typeof revision === 'function' ? revision(before) : revision;
		if (!changes) {
			return { task: await refreshed(id, known, before) };
		}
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
		changeStatus: (actorId, id, status, onlyIf = () => true) =>
			change(
				{ actorId, action: 'task.status' },
				id,
				(current) => (onlyIf(current) ? { status } : undefined),
				() => ({ status })
			),
		onAssigned
	};
}
