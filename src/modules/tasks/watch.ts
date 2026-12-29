/*
 * Le signalement des pannes du module : au journal et aux mainteneurs, avec la même
 * référence (ADR 0007). Une alerte par source et par sorte d'erreur pendant une panne, dès
 * le premier échec ; elle repart à la panne suivante, et chaque jour, car une alerte
 * peut se perdre.
 */

import type { Alerter } from '../../core/alerter.js';
import { describeError } from '../../core/errors.js';
import type { Logger } from '../../core/logger.js';
import { newReference } from '../../core/reference.js';
import { dayOf } from './domain/dates.js';
import type { Day } from './domain/task.js';

export interface WatchDeps {
	readonly alerter: Alerter;
	readonly logger: Logger;
	readonly now: () => Date;
}

/** Des identifiants et des nombres, jamais un nom ni un contenu. */
type Context = Readonly<Record<string, string | number>>;

export interface Watch {
	/**
	 * Ne retarde pas l'appelant et ne lève jamais. Sans contexte, une répétition n'apprend
	 * rien : elle n'est pas journalisée.
	 */
	failed(error: unknown, context: Context & { readonly message: string }): void;
	/** Tout remarche. `message` va au journal si une panne avait été signalée. */
	ended(message?: string): void;
}

/**
 * Pour une action : rien ne dit quand elle remarcherait. Chaque échec est donc signalé
 * comme une panne à lui seul, et l'alerteur limite les répétitions.
 */
export function createActionWatch(deps: WatchDeps, source: string): Pick<Watch, 'failed'> {
	const watch = createWatch(deps, source);
	return {
		failed(error, context) {
			watch.failed(error, context);
			watch.ended();
		}
	};
}

export function createWatch({ alerter, logger, now }: WatchDeps, source: string): Watch {
	/** Les sortes déjà signalées dans cette panne, ce jour-là : nom et code. */
	const reported = new Set<string>();
	let day: Day | undefined;

	async function alert(error: unknown, reference: string): Promise<void> {
		try {
			await alerter.alert({ source, error, reference });
		} catch (failure) {
			logger.warn({ source, reference, err: describeError(failure) }, 'échec non signalé');
		}
	}

	return {
		failed(error, { message, ...context }) {
			const today = dayOf(now());
			if (day !== today) {
				day = today;
				reported.clear();
			}
			const err = describeError(error);
			const kind = `${err.name}|${String(err.code)}`;
			if (!reported.has(kind)) {
				reported.add(kind);
				const reference = newReference();
				logger.warn({ ...context, reference, err }, message);
				void alert(error, reference);
			} else if (Object.keys(context).length > 0) {
				logger.warn({ ...context, err }, message);
			}
		},
		ended(message) {
			if (reported.size > 0 && message !== undefined) {
				logger.info(message);
			}
			reported.clear();
		}
	};
}
