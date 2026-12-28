import { dueDay } from './dates.js';
import { isOpen, PRIORITIES, type Day, type Task } from './task.js';

const COLLATOR = new Intl.Collator('fr');

/** Une tâche ouverte dont la fin, sinon le début, est passée. */
export function isOverdue(task: Task, today: Day): boolean {
	return (
		isOpen(task.status) && task.due !== undefined && today > dueDay(task.due.end ?? task.due.start)
	);
}

function compareDays(a: Task, b: Task): number {
	if (!a.due || !b.due) {
		return Number(!a.due) - Number(!b.due);
	}
	return dueDay(a.due.start).localeCompare(dueDay(b.due.start));
}

/** Plus la priorité presse, plus le rang est haut ; sans priorité, -1. */
function priorityRank({ priority }: Task): number {
	return priority ? PRIORITIES.indexOf(priority) : -1;
}

/** Retard, échéance, priorité, titre ; l'identifiant départage les homonymes. */
export function compareTasks(today: Day): (a: Task, b: Task) => number {
	return (a, b) =>
		Number(isOverdue(b, today)) - Number(isOverdue(a, today)) ||
		compareDays(a, b) ||
		priorityRank(b) - priorityRank(a) ||
		COLLATOR.compare(a.title, b.title) ||
		a.id.localeCompare(b.id);
}
