/* Des abonnés isolés : l'échec de l'un ne touche ni l'appelant ni les autres. */

import { createWatch, type WatchDeps } from './watch.js';

export function createListeners<Args extends unknown[]>(deps: WatchDeps, message: string) {
	const listeners: ((...args: Args) => unknown)[] = [];
	// Ils traitent leurs pannes eux-mêmes : ce qui remonte ici est un bogue.
	const watch = createWatch(deps, 'tasks/interne');
	return {
		add: (listener: (...args: Args) => void): void => {
			listeners.push(listener);
		},
		emit: (...args: Args): void => {
			for (const [index, listener] of listeners.entries()) {
				// L'exécuteur part tout de suite et attrape le lever comme le rejet.
				new Promise((resolve) => {
					resolve(listener(...args));
				}).catch((error: unknown) => {
					watch.failed(error, { message, listener: index });
				});
			}
		}
	};
}
