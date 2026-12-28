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

/** Ce qui reste à écrire pour une tâche : l'oubli d'abord, puis le jour vu finie. */
interface Need {
	readonly forget: boolean;
	readonly day?: Day;
}

/** `dueBefore` avec un jour aussi lointain liste toutes les fins notées. */
const EVERY_DAY: Day = '9999-12-31';

/** Une seule demande par tâche : la file ne grandit pas pendant une panne. */
function createPending(
	completions: CompletionDeps['completions'],
	report: (error: unknown) => void
) {
	// Une demande n'est jamais modifiée, seulement remplacée : on sait si elle a changé.
	const pending = new Map<string, Need>();

	async function send(taskId: string, { forget, day }: Need): Promise<void> {
		if (forget) {
			await completions.forget(taskId);
		}
		if (day !== undefined) {
			await completions.seen(taskId, day);
		}
	}

	/** Faux quand la base est injoignable : inutile de continuer. */
	async function sendPending(): Promise<boolean> {
		for (const [taskId, need] of pending) {
			try {
				await send(taskId, need);
				if (pending.get(taskId) === need) {
					pending.delete(taskId);
				}
			} catch (error) {
				report(error);
				if (error instanceof TransientError) {
					return false;
				}
			}
		}
		return true;
	}

	/** Avec un jour, la tâche est vue finie ; sans, elle est oubliée. Le premier jour reste. */
	const add = (taskId: string, day?: Day): void => {
		const need = pending.get(taskId);
		pending.set(
			taskId,
			day === undefined
				? { forget: true }
				: { forget: need?.forget ?? false, day: need?.day ?? day }
		);
	};

	return { pending, sendPending, add };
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

	const { pending, sendPending, add } = createPending(completions, report);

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
			gone.forEach((taskId) => {
				add(taskId);
			});
			flush();
		}
	}

	async function drain(): Promise<void> {
		if ((await sendPending()) && stillDone) {
			await reconcileNow(stillDone);
		}
		// Une panne est annoncée une fois, jusqu'à ce que tout soit parti.
		failing &&= pending.size > 0 || stillDone !== undefined;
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
				add(taskId, done ? dayOf(now()) : undefined);
				flush();
			}
		}
	};
}
