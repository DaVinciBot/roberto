/* Ce qu'on rappelle à qui, et où. */

import { addDays, deadlineDay, weekdayOf } from './dates.js';
import type { BureauSettings, Destination } from './settings.js';
import { compareTasks } from './sorting.js';
import { isOpen, type Day, type Task } from './task.js';

export type DestinationKey = 'dm' | `channel:${string}`;

/** Un jour choisi avant l'échéance (0 : le jour même), ou un jour de relance en retard. */
function isDue(task: Task, { daysBefore, overdueWeekdays }: BureauSettings, today: Day): boolean {
	if (!task.due || !isOpen(task.status)) {
		return false;
	}
	const deadline = deadlineDay(task.due);
	return today > deadline
		? overdueWeekdays.includes(weekdayOf(today))
		: daysBefore.some((count) => addDays(today, count) === deadline);
}

/** Les tâches de cette personne à rappeler aujourd'hui, les retards d'abord. */
export function dueForReminder(
	tasks: readonly Task[],
	notionId: string,
	settings: BureauSettings,
	today: Day
): Task[] {
	return tasks
		.filter((task) => task.assigneeIds.includes(notionId) && isDue(task, settings, today))
		.sort(compareTasks(today));
}

/** Dans un salon, celui du premier pôle ; sans tableau, le message privé. */
export function destinationsOf(
	tasks: readonly Task[],
	destination: Destination,
	channelOfPole: (poleId: string) => string | undefined
): Map<DestinationKey, Task[]> {
	const found = new Map<DestinationKey, Task[]>();
	const add = (key: DestinationKey, task: Task): void => {
		const list = found.get(key);
		if (list) {
			list.push(task);
		} else {
			found.set(key, [task]);
		}
	};
	for (const task of tasks) {
		const [first] = task.poleIds;
		const channelId =
			destination === 'dm' || first === undefined ? undefined : channelOfPole(first);
		if (destination !== 'channel' || channelId === undefined) {
			add('dm', task);
		}
		if (channelId !== undefined) {
			add(`channel:${channelId}`, task);
		}
	}
	return found;
}
