/* Le vrai alerteur, sa fenêtre de 15 minutes comprise, devant un faux webhook. */

import type { Mock } from 'vitest';
import { createAlerter } from '../../src/adapters/alerts.js';
import type { Alerter } from '../../src/core/alerter.js';
import { answering, captureLogger, recordingFetch } from '../adapters/support.js';

export function createWebhook(now: () => Date) {
	let status = 204;
	const { fetch, requests } = recordingFetch(() => answering(status)(undefined));
	const alerter = createAlerter('https://discord.example.test/api/webhooks/1/jeton', {
		store: { save: () => Promise.resolve() },
		logger: captureLogger().logger,
		fetch,
		now
	});
	const received: string[] = [];
	const counted: Alerter = {
		async alert(input) {
			const before = requests.length;
			const accepted = status < 400;
			await alerter.alert(input);
			if (accepted) {
				received.push(
					...requests.slice(before).map(({ body }) => (body as { content: string }).content)
				);
			}
		}
	};
	return {
		alerter: counted,
		/** Ce que le salon a reçu. */
		received: () => received,
		/** « source nom code », pour chaque alerte reçue. */
		kinds: () =>
			received.map((text) =>
				['Source', 'Erreur', 'Code']
					.map((field) => new RegExp(`${field} : \`(.*)\``).exec(text)?.[1])
					.filter((value) => value !== undefined)
					.join(' ')
			),
		/** Le webhook refuse tout, jusqu'à nouvel ordre. */
		answer: (next: number) => void (status = next)
	};
}

/** Branche un banc dessus. */
export function plugWebhook(h: { alert: Mock; clock: { now: Date } }) {
	const webhook = createWebhook(() => h.clock.now);
	h.alert.mockImplementation((...args: unknown[]) =>
		webhook.alerter.alert(args[0] as Parameters<Alerter['alert']>[0])
	);
	return webhook;
}
