/*
 * Signalement des pannes, et suivi de ce qui doit finir avant la sortie du
 * processus.
 */

import { randomUUID } from 'node:crypto';
import type { Alerter } from './core/alerter.js';
import { describeError } from './core/errors.js';
import type { Logger } from './core/logger.js';

export interface Pending {
	/** Suit un travail jusqu'à sa fin, réussie ou non. */
	add(work: Promise<unknown>): void;
	/** Attend qu'il ne reste rien, travaux ajoutés pendant l'attente compris. Sans limite. */
	drain(): Promise<void>;
}

export function createPending(): Pending {
	const running = new Set<Promise<void>>();
	return {
		add(work) {
			const forget = (): void => {
				running.delete(settled);
			};
			const settled: Promise<void> = work.then(forget, forget);
			running.add(settled);
		},
		async drain() {
			while (running.size > 0) {
				await Promise.all(running);
			}
		}
	};
}

export const newReference = (): string => randomUUID().slice(0, 8);

export interface Reporter {
	/** L'alerteur à donner à qui alerte : chaque envoi est suivi. */
	readonly alerter: Alerter;
	/** Journalise et alerte avec la même référence. Ne lève pas. */
	report(source: string, error: unknown, reference?: string): void;
	/** Attend l'envoi de toutes les alertes. */
	drain(): Promise<void>;
}

export function createReporter(target: Alerter, logger: Logger): Reporter {
	const sending = createPending();
	const alerter: Alerter = {
		alert(input) {
			const sent = Promise.resolve().then(() => target.alert(input));
			sending.add(sent);
			return sent;
		}
	};
	return {
		alerter,
		report(source, error, reference = newReference()) {
			logger.error({ source, reference, error: describeError(error) }, 'panne signalée');
			alerter.alert({ source, error, reference }).catch((failure: unknown) => {
				logger.warn({ source, reference, error: describeError(failure) }, 'échec non signalé');
			});
		},
		drain: () => sending.drain()
	};
}
