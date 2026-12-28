/* Les échecs des rappels : au journal chacun, et une seule alerte par panne inattendue. */

import type { Alerter } from '../../core/alerter.js';
import { describeError } from '../../core/errors.js';
import type { Logger } from '../../core/logger.js';
import { newReference } from '../../core/reference.js';
import { isPassing } from './reminderAttempts.js';

export function createAlarm({ alerter, logger }: { alerter: Alerter; logger: Logger }) {
	/** Ce qui échoue encore : la panne est finie quand il n'y a plus rien. */
	const broken = new Set<string>();

	return {
		async failed(key: string, error: unknown, context: { userId?: string; message: string }) {
			const { userId, message } = context;
			logger.warn({ ...(userId && { userId }), err: describeError(error) }, message);
			if (isPassing(error)) {
				return;
			}
			const first = broken.size === 0;
			broken.add(key);
			if (first) {
				const alert = { source: 'tasks/rappels', error, reference: newReference() };
				await alerter.alert(alert).catch(() => undefined);
			}
		},
		recovered: (key: string): void => void broken.delete(key),
		reset: (): void => {
			broken.clear();
		}
	};
}

export type Alarm = ReturnType<typeof createAlarm>;
