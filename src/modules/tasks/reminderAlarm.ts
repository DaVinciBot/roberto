/* Les échecs des rappels : au journal chacun, et une alerte par sorte de panne et par jour. */

import type { Alerter } from '../../core/alerter.js';
import { describeError } from '../../core/errors.js';
import type { Logger } from '../../core/logger.js';
import { newReference } from '../../core/reference.js';
import { dayOf } from './domain/dates.js';
import type { Day } from './domain/task.js';
import { isPassing } from './reminderErrors.js';

interface AlarmDeps {
	readonly alerter: Alerter;
	readonly logger: Logger;
	readonly now: () => Date;
}

export function createAlarm({ alerter, logger, now }: AlarmDeps) {
	/** Les sortes déjà signalées ce jour-là : nom et code, jamais de contenu. */
	const alerted = new Set<string>();
	let day: Day | undefined;

	return {
		async failed(error: unknown, context: { userId?: string; message: string }) {
			const { userId, message } = context;
			const described = describeError(error);
			logger.warn({ ...(userId && { userId }), err: described }, message);
			if (isPassing(error)) {
				return;
			}
			if (day !== dayOf(now())) {
				day = dayOf(now());
				alerted.clear();
			}
			const kind = `${described.name}|${String(described.code)}`;
			if (!alerted.has(kind)) {
				alerted.add(kind);
				const alert = { source: 'tasks/rappels', error, reference: newReference() };
				await alerter.alert(alert).catch(() => undefined);
			}
		}
	};
}

export type Alarm = ReturnType<typeof createAlarm>;
