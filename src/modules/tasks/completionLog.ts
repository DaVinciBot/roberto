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

/** `dueBefore` avec un jour aussi lointain liste toutes les fins notées. */
const EVERY_DAY: Day = '9999-12-31';

/** Les écritures à faire, envoyées dans leur ordre. */
function createPending(
	completions: CompletionDeps['completions'],
	report: (error: unknown) => void
) {
	const pending: Write[] = [];

	const send = ({ taskId, day }: Write): Promise<void> =>
		day === undefined ? completions.forget(taskId) : completions.seen(taskId, day);

	/** Faux quand la base est injoignable : inutile de continuer. */
	async function sendPending(): Promise<boolean> {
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
				report(error);
				if (error instanceof TransientError) {
					return false;
				}
				refused.add(write.taskId);
				index += 1;
			}
		}
		return true;
	}

	return { pending, sendPending };
}

export function createCompletionLog({ completions, now, logger }: CompletionDeps) {
	let tail = Promise.resolve();
	let scheduled = false;
	let failing = false;
	/** La réconciliation demandée et pas encore faite. */
	let stillDone: ((taskId: string) => boolean) | undefined;

	function report(error: unknown): void {
		if (!failing) {
			failing = true;
			logger.warn({ err: describeError(error) }, 'tâches : suivi des fins en échec');
		}
	}

	const { pending, sendPending } = createPending(completions, report);

	/**
	 * Oublie les fins notées des tâches qui ne sont plus finies. L'état est lu après la
	 * liste, et l'oubli mis en file aussitôt : une fin écrite depuis passe après lui.
	 */
	async function reconcileNow(isDone: (taskId: string) => boolean): Promise<void> {
		let noted: string[];
		try {
			noted = await completions.dueBefore(EVERY_DAY);
		} catch (error) {
			report(error);
			return;
		}
		stillDone = undefined;
		const gone = noted.filter((taskId) => !isDone(taskId));
		if (gone.length > 0) {
			pending.push(...gone.map((taskId) => ({ taskId })));
			flush();
		}
	}

	async function drain(): Promise<void> {
		if ((await sendPending()) && stillDone) {
			await reconcileNow(stillDone);
		}
		// Une panne est annoncée une fois, jusqu'à ce que tout soit parti.
		failing &&= pending.length > 0 || stillDone !== undefined;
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
		/** Après un chargement complet ; `isDone` dit l'état du moment. */
		reconcile(isDone: (taskId: string) => boolean): void {
			stillDone = isDone;
			flush();
		},
		track(taskId: string, before: Status | undefined, after: Status | undefined): void {
			const done = after === 'Terminée';
			if ((before === 'Terminée') !== done) {
				pending.push(done ? { taskId, day: dayOf(now()) } : { taskId });
				flush();
			}
		}
	};
}
