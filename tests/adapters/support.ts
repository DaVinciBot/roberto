import { vi } from 'vitest';
import { createLogger } from '../../src/core/logger.js';

export const SUPABASE = { url: 'https://projet.example.test', serviceRoleKey: 'cle-de-service' };

export interface SentRequest {
	url: URL;
	method: string | undefined;
	headers: Headers;
	body: unknown;
	signal: AbortSignal | null | undefined;
	redirect: RequestInit['redirect'];
}

export type Answer = (signal: AbortSignal | null | undefined) => Response | Promise<Response>;

export const answering =
	(status: number, body?: unknown): Answer =>
	() =>
		new Response(body === undefined ? null : JSON.stringify(body), { status });

/** Ne répond jamais, mais obéit au signal comme le vrai `fetch`. */
export const hanging: Answer = (signal) =>
	new Promise((_, reject) => {
		signal?.addEventListener('abort', () => {
			reject(signal.reason as Error);
		});
	});

/** `fetch` factice : note chaque requête HTTP et répond comme demandé. */
export function recordingFetch(answer: Answer = answering(201)) {
	const requests: SentRequest[] = [];
	const fetch = vi.fn((input: string | URL | Request, init?: RequestInit) => {
		requests.push({
			url: new URL(input instanceof Request ? input.url : input),
			method: init?.method,
			headers: new Headers(init?.headers),
			body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
			signal: init?.signal,
			redirect: init?.redirect
		});
		return Promise.resolve().then(() => answer(init?.signal));
	});
	return { fetch, requests };
}

export function captureLogger() {
	const lines: string[] = [];
	const logger = createLogger('debug', { write: (line: string) => lines.push(line) });
	const entries = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
	return { logger, entries, output: () => lines.join('') };
}

/**
 * Faux minuteurs, `AbortSignal.timeout` compris : Node ne le branche pas sur
 * `setTimeout`, que Vitest remplace.
 */
export function useFakeTimeouts(): void {
	vi.useFakeTimers();
	vi.spyOn(AbortSignal, 'timeout').mockImplementation((delay) => {
		const controller = new AbortController();
		setTimeout(() => {
			controller.abort(new DOMException('délai dépassé', 'TimeoutError'));
		}, delay);
		return controller.signal;
	});
}
