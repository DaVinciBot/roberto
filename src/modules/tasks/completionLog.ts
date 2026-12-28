/*
 * Le suivi des tâches finies : note le passage à « Terminée » et la sortie de ce statut.
 * Les écritures partent une à une, dans l'ordre, sans retenir l'appelant ; celles qui
 * échouent sont gardées pour la prochaine relecture.
 */

import { describeError, TransientError } from '../../core/errors.js';
import type { Logger } from '../../core/logger.js';
import { dayOf } from './domain/dates.js';
import type { Day, Status } from './domain/task.js';
import type { TasksRepository } from './repository.js';

export interface CompletionDeps {
	readonly completions: TasksRepository['completions'];
	readonly now: () => Date;
	readonly logger: Logger;
}

/** Avec un jour : la tâche est vue finie ; sans : elle est oubliée. */
interface Write {
	readonly taskId: string;
	readonly day?: Day;
}

export function createCompletionLog({ completions, now, logger }: CompletionDeps) {
	const pending: Write[] = [];
	let tail = Promise.resolve();
	let scheduled = false;
	let failing = false;

	const send = ({ taskId, day }: Write): Promise<void> =>
		day === undefined ? completions.forget(taskId) : completions.seen(taskId, day);

	async function drain(): Promise<void> {
		const refused = new Set<string>();
		let index = 0;
		for (let write = pending[0]; write; write = pending[index]) {
			// Après un refus, les écritures suivantes de la même tâche attendent leur tour.
			if (refused.has(write.taskId)) {
				index += 1;
				continue;
			}
			try {
				await send(write);
				pending.splice(index, 1);
			} catch (error) {
				if (!failing) {
					failing = true;
					logger.warn({ err: describeError(error) }, 'tâches : suivi des fins en échec');
				}
				// Base injoignable : inutile d'essayer le reste.
				if (error instanceof TransientError) {
					return;
				}
				refused.add(write.taskId);
				index += 1;
			}
		}
		failing = pending.length > 0;
	}

	function flush(): void {
		if (!scheduled) {
			scheduled = true;
			tail = tail.then(() => {
				scheduled = false;
				return drain();
			});
		}
	}

	return {
		flush,
		track(taskId: string, before: Status | undefined, after: Status | undefined): void {
			const done = after === 'Terminée';
			if ((before === 'Terminée') !== done) {
				pending.push(done ? { taskId, day: dayOf(now()) } : { taskId });
				flush();
			}
		}
	};
}
