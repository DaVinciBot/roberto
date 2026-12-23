/* Alertes aux mainteneurs : webhook Discord et table Supabase. */

import type { Alerter } from '../core/alerter.js';
import { DataError, describeError, TransientError } from '../core/errors.js';
import type { Logger } from '../core/logger.js';

export interface AlertStore {
	save(alert: { source: string; errorName: string; reference: string }): Promise<void>;
}

/** Une alerte par destination, source et erreur sur cette durée. */
const WINDOW_MS = 15 * 60_000;
const TIMEOUT_MS = 5_000;
/** Par valeur : le message entier reste loin des 2000 caractères de Discord. */
const MAX_VALUE_LENGTH = 200;

/** En code, ni Markdown ni mention : il suffit d'empêcher la valeur d'en sortir. */
function quote(value: string | number): string {
	const flat = String(value).replaceAll('`', "'").replaceAll(/\s+/g, ' ');
	return `\`${flat.slice(0, MAX_VALUE_LENGTH) || '-'}\``;
}

/** Texte destiné aux mainteneurs, pas aux membres : il reste hors de `locales/`. */
function alertText(
	source: string,
	{ name, code }: ReturnType<typeof describeError>,
	reference: string
): string {
	return [
		'**Alerte Roberto**',
		`Source : ${quote(source)}`,
		`Erreur : ${quote(name)}`,
		...(code === undefined ? [] : [`Code : ${quote(code)}`]),
		`Référence : ${quote(reference)}`
	].join('\n');
}

/** Rend la main au bout du délai, même si le travail ignore tout signal. */
async function withLimit(work: Promise<void>): Promise<void> {
	let timer: NodeJS.Timeout | undefined;
	const limit = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			reject(new TransientError('délai dépassé'));
		}, TIMEOUT_MS);
	});
	try {
		await Promise.race([work, limit]);
	} finally {
		clearTimeout(timer);
	}
}

/** Ni le corps de la réponse ni l'URL, qui est secrète, ne sont lus ou recopiés. */
async function postWebhook(send: typeof fetch, url: string, content: string): Promise<void> {
	const response = await send(url, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
		redirect: 'error',
		signal: AbortSignal.timeout(TIMEOUT_MS)
	});
	// Jamais lu : l'abandonner libère la connexion.
	await response.body?.cancel().catch(() => undefined);
	if (!response.ok) {
		const status = String(response.status);
		throw response.status === 429 || response.status >= 500
			? new TransientError('webhook indisponible', status)
			: new DataError('webhook refusé', status);
	}
}

/** Fenêtres ouvertes, les expirées étant retirées à chaque demande. */
function createWindows(now: () => Date) {
	const open = new Map<string, { at: number }>();
	/** Réserve la fenêtre et rend de quoi la libérer, ou rien si elle est prise. */
	return (key: string): (() => void) | undefined => {
		const at = now().getTime();
		for (const [other, slot] of open) {
			if (at - slot.at >= WINDOW_MS) {
				open.delete(other);
			}
		}
		if (open.has(key)) {
			return undefined;
		}
		const slot = { at };
		open.set(key, slot);
		return () => {
			if (open.get(key) === slot) {
				open.delete(key);
			}
		};
	};
}

export function createAlerter(
	webhookUrl: string,
	deps: { store: AlertStore; logger: Logger; fetch: typeof fetch; now: () => Date }
): Alerter {
	const { store, logger } = deps;
	const reserve = createWindows(deps.now);

	return {
		async alert({ source, error, reference }) {
			const described = describeError(error);

			/** Chaque destination a sa fenêtre, que seul son propre échec libère. */
			async function deliver(
				destination: 'discord' | 'supabase',
				send: () => Promise<void>
			): Promise<void> {
				const context = { destination, source, reference };
				const key = JSON.stringify([destination, source, described.name, described.code]);
				const release = reserve(key);
				if (!release) {
					logger.info({ ...context, error: described }, 'alerte déjà envoyée');
					return;
				}
				try {
					await withLimit(send());
				} catch (failure) {
					// Journalisé, jamais alerté : ce serait une boucle.
					const reason = describeError(failure);
					// Insister sur un webhook qui limite le débit prolonge la limite.
					if (destination !== 'discord' || reason.code !== '429') {
						release();
					}
					logger.warn({ ...context, error: reason }, 'alerte non transmise');
				}
			}

			await Promise.all([
				deliver('discord', () =>
					postWebhook(deps.fetch, webhookUrl, alertText(source, described, reference))
				),
				deliver('supabase', () => store.save({ source, errorName: described.name, reference }))
			]);
		}
	};
}
