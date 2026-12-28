/* Passage d'une page Notion à une tâche et retour. */

import type { PageObjectResponse } from '@notionhq/client';
import type { Due, Priority, Status, Task } from '../../modules/tasks/domain/task.js';
import type { NewTask, TaskChanges } from '../../modules/tasks/store.js';

export const FIELDS = {
	title: 'Nom',
	status: 'Status',
	assignees: 'Assignés',
	due: 'Deadline',
	priority: 'Priorité',
	poles: 'Project',
	parent: 'Parent-task',
	subtasks: 'Sub-tasks',
	blockedBy: 'Blocked by'
} as const;

/** Le type attendu de chaque champ. */
export const FIELD_TYPES: Readonly<Record<string, string>> = {
	[FIELDS.title]: 'title',
	[FIELDS.status]: 'status',
	[FIELDS.assignees]: 'people',
	[FIELDS.due]: 'date',
	[FIELDS.priority]: 'select',
	[FIELDS.poles]: 'relation',
	[FIELDS.parent]: 'relation',
	[FIELDS.subtasks]: 'relation',
	[FIELDS.blockedBy]: 'relation'
};

/** Le métier lit une heure sans décalage comme une heure de Paris. */
const TIME_ZONE = 'Europe/Paris';
/** Une date-heure sans `Z` ni décalage. */
const WALL_TIME = /T[\d:.]+$/;
/** Limite de Notion par morceau de texte. */
const TEXT_LIMIT = 2_000;

export interface Vocabulary {
	readonly statuses: readonly Status[];
	readonly priorities: readonly Priority[];
}

export type Properties = PageObjectResponse['properties'];
type Property = Properties[string];
type PropertyOf<T extends Property['type']> = Extract<Property, { type: T }>;

/** Pourquoi une page ne se lit pas : un code, jamais son contenu. */
export interface Unreadable {
	readonly unreadable:
		'unknown_status' | 'unknown_priority' | 'unexpected_property' | 'unsupported_time_zone';
}

class UnreadablePage extends Error {
	constructor(readonly reason: Unreadable['unreadable']) {
		super(reason);
	}
}

function property<T extends Property['type']>(
	properties: Properties,
	name: string,
	type: T
): PropertyOf<T> {
	const found = properties[name];
	if (found?.type !== type) {
		throw new UnreadablePage('unexpected_property');
	}
	return found as PropertyOf<T>;
}

function known<T extends string>(
	name: string | undefined,
	all: readonly T[],
	reason: Unreadable['unreadable']
): T {
	const found = all.find((item) => item === name);
	if (found === undefined) {
		throw new UnreadablePage(reason);
	}
	return found;
}

function relatedIds(properties: Properties, name: string): string[] {
	return property(properties, name, 'relation').relation.map(({ id }) => id);
}

function readDue(properties: Properties): Due | undefined {
	const { date } = property(properties, FIELDS.due, 'date');
	if (!date) {
		return undefined;
	}
	const { time_zone: zone, start, end } = date;
	const elsewhere = zone !== null && zone !== TIME_ZONE;
	if (elsewhere && [start, end].some((value) => value !== null && WALL_TIME.test(value))) {
		throw new UnreadablePage('unsupported_time_zone');
	}
	return date.end === null ? { start: date.start } : { start: date.start, end: date.end };
}

function read(page: PageObjectResponse, vocabulary: Vocabulary): Task {
	const { properties } = page;
	const title = property(properties, FIELDS.title, 'title').title;
	const status = property(properties, FIELDS.status, 'status').status?.name;
	const priority = property(properties, FIELDS.priority, 'select').select?.name;
	const assignees = property(properties, FIELDS.assignees, 'people').people;
	const due = readDue(properties);
	const [parentId] = relatedIds(properties, FIELDS.parent);
	return {
		id: page.id,
		url: page.url,
		title: title.map((text) => text.plain_text).join(''),
		status: known(status, vocabulary.statuses, 'unknown_status'),
		assigneeIds: assignees.map(({ id }) => id),
		...(due && { due }),
		...(priority !== undefined && {
			priority: known(priority, vocabulary.priorities, 'unknown_priority')
		}),
		poleIds: relatedIds(properties, FIELDS.poles),
		...(parentId !== undefined && { parentId }),
		subtaskIds: relatedIds(properties, FIELDS.subtasks),
		blockedByIds: relatedIds(properties, FIELDS.blockedBy)
	};
}

/** Les listes de la page doivent être complètes. */
export function toTask(page: PageObjectResponse, vocabulary: Vocabulary): Task | Unreadable {
	try {
		return read(page, vocabulary);
	} catch (error) {
		if (error instanceof UnreadablePage) {
			return { unreadable: error.reason };
		}
		throw error;
	}
}

/** Coupe à `max` unités au plus, sans séparer les deux moitiés d'un caractère. */
export function cut(text: string, max: number): string {
	if (text.length <= max) {
		return text;
	}
	const last = text.charCodeAt(max - 1);
	return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

function chunks(text: string): string[] {
	const parts: string[] = [];
	for (let rest = text; rest !== '';) {
		const part = cut(rest, TEXT_LIMIT);
		parts.push(part);
		rest = rest.slice(part.length);
	}
	return parts;
}

function textItem(content: string, url?: string) {
	const link = url === undefined ? {} : { link: { url } };
	return { type: 'text' as const, text: { content, ...link } };
}

export interface ParagraphBlock {
	type: 'paragraph';
	paragraph: { rich_text: ReturnType<typeof textItem>[] };
}

const paragraph = (content: string, url?: string): ParagraphBlock => ({
	type: 'paragraph',
	paragraph: { rich_text: [textItem(content, url)] }
});

/** Le corps d'une page : la description, puis le lien du message. */
export function paragraphs(
	description: string | undefined,
	sourceUrl: string | undefined
): ParagraphBlock[] {
	const blocks = chunks(description ?? '').map((part) => paragraph(part));
	return sourceUrl === undefined ? blocks : [...blocks, paragraph(sourceUrl, sourceUrl)];
}

const references = (ids: readonly string[]) => ids.map((id) => ({ id }));

/** Seuls les champs donnés sont écrits ; `null` vide le champ. */
export function toProperties(changes: TaskChanges) {
	const { title, status, assigneeIds, due, priority, poleIds } = changes;
	return {
		...(title !== undefined && {
			[FIELDS.title]: { title: chunks(title).map((part) => textItem(part)) }
		}),
		...(status !== undefined && { [FIELDS.status]: { status: { name: status } } }),
		...(assigneeIds !== undefined && {
			[FIELDS.assignees]: { people: references(assigneeIds) }
		}),
		...(due !== undefined && { [FIELDS.due]: { date: due && { ...due } } }),
		...(priority !== undefined && {
			[FIELDS.priority]: { select: priority === null ? null : { name: priority } }
		}),
		...(poleIds !== undefined && { [FIELDS.poles]: { relation: references(poleIds) } })
	};
}

export function newProperties({ title, assigneeIds, due, priority, poleIds }: NewTask) {
	return toProperties({
		title,
		assigneeIds,
		poleIds,
		...(due !== undefined && { due: { start: due } }),
		...(priority !== undefined && { priority })
	});
}
