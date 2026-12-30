/* Contenu du faux Notion et sa mise au format des réponses de l'API. */

import { PRIORITIES, STATUSES } from '../../src/modules/tasks/domain/task.js';

export const TOKEN = 'jeton-notion-factice';
export const TASKS_SOURCE = '11111111-1111-4111-8111-111111111111';
export const POLES_SOURCE = '22222222-2222-4222-8222-222222222222';

/** Au-delà, une réponse de page ne porte pas toute la liste. */
export const LIST_LIMIT = 25;

export type PropertyType = 'title' | 'status' | 'people' | 'date' | 'select' | 'relation';

export interface SchemaProperty {
	id: string;
	type: PropertyType | 'multi_select';
	options?: string[];
}

export type Value =
	string | string[] | { start: string; end?: string | null; time_zone?: string | null } | null;

export interface FakePage {
	id: string;
	sourceId: string;
	inTrash: boolean;
	isArchived: boolean;
	lastEdited: string;
	/** Par nom de champ. */
	values: Record<string, Value>;
	blocks: Record<string, unknown>[];
}

export interface FakeUser {
	id: string;
	type: 'person' | 'bot';
	name: string | null;
	email?: string;
}

export function taskSchema(): Record<string, SchemaProperty> {
	return {
		Nom: { id: 'title', type: 'title' },
		Status: { id: 'stat', type: 'status', options: [...STATUSES] },
		Assignés: { id: 'who%3A', type: 'people' },
		Deadline: { id: 'dead', type: 'date' },
		Priorité: { id: 'prio', type: 'select', options: [...PRIORITIES] },
		Project: { id: 'proj', type: 'relation' },
		'Parent-task': { id: 'pare', type: 'relation' },
		'Sub-tasks': { id: 'subs', type: 'relation' },
		'Blocked by': { id: 'bloc', type: 'relation' }
	};
}

export const fakeId = (n: number): string =>
	`00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const plain = (content: string, link?: string) => ({
	type: 'text',
	text: { content, link: link === undefined ? null : { url: link } },
	plain_text: content,
	href: link ?? null
});

function list(value: Value | undefined): string[] {
	return Array.isArray(value) ? value : [];
}

/** La valeur d'un champ telle qu'une réponse de page la porte, liste tronquée comprise. */
export function propertyValue(property: SchemaProperty, value: Value | undefined): unknown {
	const { id, type } = property;
	switch (type) {
		case 'title':
			return { id, type, title: typeof value === 'string' && value ? [plain(value)] : [] };
		case 'people': {
			const people = list(value).slice(0, LIST_LIMIT);
			return { id, type, people: people.map((user) => ({ object: 'user', id: user })) };
		}
		case 'relation': {
			const all = list(value);
			const relation = all.slice(0, LIST_LIMIT).map((page) => ({ id: page }));
			return { id, type, relation, has_more: all.length > LIST_LIMIT };
		}
		case 'date': {
			const date = typeof value === 'object' && value && !Array.isArray(value) ? value : null;
			const full = date && {
				start: date.start,
				end: date.end ?? null,
				time_zone: date.time_zone ?? null
			};
			return { id, type, date: full };
		}
		case 'multi_select':
			return { id, type, multi_select: [] };
		default:
			return { id, type, [type]: typeof value === 'string' ? { name: value } : null };
	}
}

export interface FakeRequest {
	method: string;
	path: string;
	query: URLSearchParams;
	body: Record<string, unknown> | undefined;
	signal: AbortSignal | null | undefined;
}

export interface NotionState {
	schema: Record<string, SchemaProperty>;
	pages: Map<string, FakePage>;
	users: FakeUser[];
	/** Au-delà, la requête est marquée incomplète. */
	queryLimit: number;
	now: () => Date;
	nextId: () => string;
}

export class Refused extends Error {
	constructor(
		readonly status: number,
		readonly code: string
	) {
		super(`message de Notion qui cite un titre : ${code}`);
	}
}
