/* Ce qui change vraiment : d'une lecture à l'autre, ou entre une saisie et la tâche. */

import type { TaskChanges } from '../store.js';
import type { Due, Task } from './task.js';

function shape(task: Task): string {
	const { url, title, status, assigneeIds, due, priority, poleIds } = task;
	const { parentId, subtaskIds, blockedByIds } = task;
	return JSON.stringify([
		[url, title, status, priority, parentId, due?.start, due?.end],
		// L'ordre des identifiants ne compte pas, comme pour une saisie.
		[assigneeIds, poleIds, subtaskIds, blockedByIds].map((ids) => [...ids].sort())
	]);
}

export function sameTask(one: Task, other: Task): boolean {
	return shape(one) === shape(other);
}

const sameIds = (one: readonly string[], other: readonly string[]): boolean => {
	const ids = new Set(one);
	return ids.size === new Set(other).size && other.every((id) => ids.has(id));
};

const sameDue = (one: Due | null, other: Due | undefined): boolean =>
	one?.start === other?.start && one?.end === other?.end;

/** Les seuls champs qui diffèrent de la tâche ; l'ordre des identifiants ne compte pas. */
export function effectiveChanges(task: Task, changes: TaskChanges): TaskChanges {
	const { title, status, assigneeIds, due, priority, poleIds } = changes;
	return {
		...(title !== undefined && title !== task.title && { title }),
		...(status !== undefined && status !== task.status && { status }),
		...(assigneeIds !== undefined && !sameIds(assigneeIds, task.assigneeIds) && { assigneeIds }),
		...(due !== undefined && !sameDue(due, task.due) && { due }),
		...(priority !== undefined && (priority ?? undefined) !== task.priority && { priority }),
		...(poleIds !== undefined && !sameIds(poleIds, task.poleIds) && { poleIds })
	};
}
