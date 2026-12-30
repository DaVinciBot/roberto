/* Les tâches d'une liste : filtres, ordre et pages. */

import { compareTasks, isOverdue } from './domain/sorting.js';
import { isOpen, type Day, type Status, type Task } from './domain/task.js';

export const PAGE_SIZE = 25;

export interface Filters {
	/** Identifiant Discord ; absent, les tâches de tout le monde. */
	readonly person?: string;
	readonly poleId?: string;
	/** Absent : les tâches ouvertes. */
	readonly status?: Status;
	readonly overdue: boolean;
}

interface Selection {
	readonly filters: Filters;
	/** Le compte Notion de `filters.person`. */
	readonly notionId: string | undefined;
	readonly today: Day;
}

export function selectTasks(tasks: readonly Task[], selection: Selection): Task[] {
	const { filters, notionId, today } = selection;
	const { poleId, status, overdue } = filters;
	return tasks
		.filter(
			(task) =>
				(notionId === undefined || task.assigneeIds.includes(notionId)) &&
				(poleId === undefined || task.poleIds.includes(poleId)) &&
				(status === undefined ? isOpen(task.status) : task.status === status) &&
				(!overdue || isOverdue(task, today))
		)
		.sort(compareTasks(today));
}

/** La page demandée, ramenée dans les pages qui existent ; la première est 0. */
export function pageOf<T>(items: readonly T[], page: number) {
	const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
	const shown = Math.min(Math.max(page, 0), pages - 1);
	const start = shown * PAGE_SIZE;
	return { page: shown, pages, items: items.slice(start, start + PAGE_SIZE) };
}
