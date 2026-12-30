/*
 * Faux Notion : un `fetch` qui garde des pages en mémoire et refuse, comme l'API, ce qu'il
 * ne connaît pas. Sert aux tests de l'adaptateur et aux parcours complets.
 */

import {
	fakeId,
	POLES_SOURCE,
	Refused,
	TASKS_SOURCE,
	taskSchema,
	TOKEN,
	type FakePage,
	type FakeRequest,
	type NotionState,
	type Value
} from './fakeNotionData.js';
import { createRoutes } from './fakeNotionRoutes.js';

export * from './fakeNotionData.js';

/** Une panne à la place de la prochaine réponse : statut HTTP, ou réseau coupé. */
export type Failure =
	{ status: number; code?: string; retryAfter?: string; reason?: string } | { thrown: Error };

export function json(
	status: number,
	body: unknown,
	headers: Record<string, string> = {}
): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json', ...headers }
	});
}

function errorResponse(
	status: number,
	code: string,
	headers?: Record<string, string>,
	reason?: string
): Response {
	const message = `titre confidentiel : ${code}`;
	const extra = reason === undefined ? {} : { additional_data: { rate_limit_reason: reason } };
	return json(status, { object: 'error', status, code, message, ...extra }, headers);
}

function failed(failure: Failure): Response {
	if ('thrown' in failure) {
		throw failure.thrown;
	}
	const { status, code = 'service_unavailable', retryAfter, reason } = failure;
	const headers = retryAfter === undefined ? undefined : { 'retry-after': retryAfter };
	return errorResponse(status, code, headers, reason);
}

export function createFakeNotion() {
	let count = 1000;
	const state: NotionState = {
		schema: taskSchema(),
		pages: new Map(),
		users: [],
		queryLimit: 10_000,
		now: () => new Date('2026-12-28T12:00:00Z'),
		nextId: () => fakeId((count += 1))
	};
	const requests: FakeRequest[] = [];
	const failures: Failure[] = [];
	const route = createRoutes(state);
	/** Une panne qui dure : toutes les réponses échouent. */
	let outage: Failure | undefined;

	const fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
		const url = new URL(input instanceof Request ? input.url : input);
		const headers = new Headers(init?.headers);
		const request: FakeRequest = {
			method: init?.method ?? 'GET',
			path: url.pathname.replace(/^\/v1\//, ''),
			query: url.searchParams,
			body:
				typeof init?.body === 'string'
					? (JSON.parse(init.body) as Record<string, unknown>)
					: undefined,
			signal: init?.signal
		};
		requests.push(request);
		return Promise.resolve().then(() => {
			const failure = failures.shift() ?? outage;
			if (failure) {
				return failed(failure);
			}
			if (headers.get('authorization') !== `Bearer ${TOKEN}`) {
				return errorResponse(401, 'unauthorized');
			}
			if (headers.get('notion-version') !== '2026-12-01') {
				return errorResponse(400, 'missing_version');
			}
			try {
				return json(200, route(request));
			} catch (error) {
				if (error instanceof Refused) {
					return errorResponse(error.status, error.code);
				}
				throw error;
			}
		});
	};

	function add(page: Partial<FakePage> & Pick<FakePage, 'values'>): FakePage {
		const full: FakePage = {
			id: state.nextId(),
			sourceId: TASKS_SOURCE,
			inTrash: false,
			isArchived: false,
			lastEdited: state.now().toISOString(),
			blocks: [],
			...page
		};
		state.pages.set(full.id, full);
		return full;
	}

	return {
		state,
		fetch,
		requests,
		/** Sans argument, Notion répond de nouveau. */
		down: (failure?: Failure) => {
			outage = failure;
		},
		/** Les prochaines réponses, dans l'ordre. */
		fail: (...next: Failure[]) => failures.push(...next),
		addTask: (values: Record<string, Value> = {}, page: Partial<FakePage> = {}) =>
			add({ ...page, values: { Nom: 'Tâche', Status: 'En cours', ...values } }),
		addPole: (title: string) => add({ sourceId: POLES_SOURCE, values: { Nom: title } }),
		renameProperty(from: string, to: string) {
			const { [from]: renamed, ...others } = state.schema;
			state.schema = renamed ? { ...others, [to]: renamed } : others;
		}
	};
}

export type FakeNotion = ReturnType<typeof createFakeNotion>;
