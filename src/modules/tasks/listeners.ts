/* Des abonnés isolés : l'échec de l'un ne touche ni l'appelant ni les autres. */

import { describeError } from '../../core/errors.js';
import type { Logger } from '../../core/logger.js';

export function createListeners<Args extends unknown[]>(logger: Logger, failure: string) {
	const listeners: ((...args: Args) => unknown)[] = [];
	const report = (error: unknown): void => {
		logger.warn({ err: describeError(error) }, failure);
	};
	return {
		add: (listener: (...args: Args) => void): void => {
			listeners.push(listener);
		},
		emit: (...args: Args): void => {
			for (const listener of listeners) {
				// L'exécuteur part tout de suite et attrape le lever comme le rejet.
				new Promise((resolve) => {
					resolve(listener(...args));
				}).catch(report);
			}
		}
	};
}
