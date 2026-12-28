/* Accès à l'API de Notion : version, délais, relances et erreurs sans contenu. */

import {
	APIResponseError,
	Client,
	ClientErrorCode,
	InvalidPathParameterError,
	isHTTPResponseError,
	RequestTimeoutError
} from '@notionhq/client';
import { DataError, describeError, TransientError } from '../../core/errors.js';
import type { Logger } from '../../core/logger.js';

const NOTION_VERSION = '2026-12-01';
const READ_TIMEOUT_MS = 30_000;
/** Notion abandonne une écriture au bout de 55 s : attendre sa réponse évite de la deviner. */
const WRITE_TIMEOUT_MS = 60_000;
const ATTEMPTS = 3;
const FIRST_DELAY_MS = 1_000;
/** Plafond de `Retry-After` : le quota d'une connexion se rouvre en une minute au plus. */
const MAX_DELAY_MS = 60_000;

export interface NotionDeps {
	readonly logger: Logger;
	readonly fetch: typeof fetch;
	readonly sleep: (ms: number) => Promise<void>;
}

/** Chaque requête a son signal : le SDK seul rendrait la main sans couper la connexion. */
function withTimeout(send: typeof fetch): typeof fetch {
	return (input, init) => {
		const url = input instanceof Request ? input.url : input.toString();
		const writes = init?.method === 'PATCH' || url.endsWith('/v1/pages');
		return send(input, {
			...init,
			redirect: 'error',
			signal: AbortSignal.timeout(writes ? WRITE_TIMEOUT_MS : READ_TIMEOUT_MS)
		});
	};
}

function isTimeout(error: unknown): boolean {
	return (
		RequestTimeoutError.isRequestTimeoutError(error) ||
		(error instanceof Error && error.name === 'TimeoutError')
	);
}

/** Seul le code est repris : le message de Notion peut citer un titre. */
function translate(error: unknown): TransientError | DataError {
	if (error instanceof InvalidPathParameterError) {
		return new DataError('identifiant Notion refusé', error.code);
	}
	if (!isHTTPResponseError(error)) {
		return new TransientError('Notion injoignable', isTimeout(error) ? 'timeout' : undefined);
	}
	const { status } = error;
	const code = error.code === ClientErrorCode.ResponseError ? String(status) : error.code;
	return status === 409 || status === 429 || status >= 500
		? new TransientError('Notion indisponible', code)
		: new DataError('requête refusée par Notion', code);
}

/** L'API bloque la connexion : insister n'y change rien. */
function isBlocked(error: unknown): boolean {
	const data = error instanceof APIResponseError ? error.additional_data : undefined;
	return data?.rate_limit_reason === 'public_api_request_blocked';
}

/** Quota, panne du serveur ou réseau : la même requête peut passer plus tard. */
function canRetry(error: unknown): boolean {
	if (error instanceof InvalidPathParameterError || isBlocked(error)) {
		return false;
	}
	return !isHTTPResponseError(error) || error.status === 429 || error.status >= 500;
}

function delayBefore(error: unknown, attempt: number): number {
	const headers = isHTTPResponseError(error) ? error.headers : undefined;
	const header = headers instanceof Headers ? headers.get('retry-after') : null;
	const seconds = header === null || header.trim() === '' ? Number.NaN : Number(header);
	const wait = seconds >= 0 ? seconds * 1_000 : FIRST_DELAY_MS * 2 ** (attempt - 1);
	return Math.min(wait, MAX_DELAY_MS);
}

export function createNotionClient(token: string, deps: NotionDeps) {
	const client = new Client({
		auth: token,
		notionVersion: NOTION_VERSION,
		fetch: withTimeout(deps.fetch),
		timeoutMs: WRITE_TIMEOUT_MS,
		// Les relances se font ici, avec une attente injectée.
		retry: false,
		// Le SDK écrirait sur la console les messages de Notion.
		logger: () => undefined
	});

	async function run<T>(operation: string, call: () => Promise<T>, attempts: number): Promise<T> {
		for (let attempt = 1; ; attempt += 1) {
			try {
				return await call();
			} catch (failure) {
				const error = translate(failure);
				if (attempt >= attempts || !canRetry(failure)) {
					throw error;
				}
				const delayMs = delayBefore(failure, attempt);
				const context = { operation, attempt, delayMs, error: describeError(error) };
				deps.logger.warn(context, 'Notion : nouvel essai');
				await deps.sleep(delayMs);
			}
		}
	}

	return {
		client,
		/** Pour ce qui se répète sans dommage : lectures et mises à jour. */
		retried: <T>(operation: string, call: () => Promise<T>) => run(operation, call, ATTEMPTS),
		/** Pour une création : la relancer pourrait faire un doublon. */
		once: <T>(operation: string, call: () => Promise<T>) => run(operation, call, 1)
	};
}

export type NotionClient = ReturnType<typeof createNotionClient>;
