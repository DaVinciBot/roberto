/* Lectures communes : listes paginées, champs tronqués et pages illisibles. */

import type { PageObjectResponse } from '@notionhq/client';
import type { Alerter } from '../../core/alerter.js';
import { DataError } from '../../core/errors.js';
import type { Logger } from '../../core/logger.js';
import type { Task } from '../../modules/tasks/domain/task.js';
import { AccessError, type NotionClient } from './client.js';
import { FIELDS, toTask, type Properties, type Vocabulary } from './mapping.js';

/** Au-delà, une réponse de page omet des personnes, sans le dire. */
const PEOPLE_LIMIT = 25;

interface ListPage<T> {
	readonly results: readonly T[];
	readonly next_cursor: string | null;
	readonly request_status?: { readonly type?: string } | undefined;
}

export type Cursor = { start_cursor: string } | Record<string, never>;

/** Lit la suite tant qu'il y en a et que `enough` ne suffit pas. */
export async function collect<T>(
	fetchPage: (cursor: Cursor) => Promise<ListPage<T>>,
	enough: (all: readonly T[]) => boolean = () => false
): Promise<T[]> {
	const all: T[] = [];
	let cursor: Cursor = {};
	for (;;) {
		const page = await fetchPage(cursor);
		// Une requête plafonnée se déclare « sans suite » : la croire ferait perdre des tâches.
		if (page.request_status?.type === 'incomplete') {
			throw new DataError('résultat Notion incomplet', 'query_result_limit_reached');
		}
		all.push(...page.results);
		if (page.next_cursor === null || enough(all)) {
			return all;
		}
		cursor = { start_cursor: page.next_cursor };
	}
}

const LIST_FIELDS = [
	FIELDS.assignees,
	FIELDS.poles,
	FIELDS.parent,
	FIELDS.subtasks,
	FIELDS.blockedBy
];

function isTruncated(property: Properties[string]): boolean {
	if (property.type === 'people') {
		return property.people.length >= PEOPLE_LIMIT;
	}
	return property.type === 'relation' && 'has_more' in property && property.has_more === true;
}

export function createReader(
	notion: NotionClient,
	deps: Vocabulary & { alerter: Alerter; logger: Logger }
) {
	/** Toutes les références d'un champ, que la page ne porte qu'en partie. */
	async function fullList(pageId: string, propertyId: string): Promise<{ id: string }[]> {
		const items = await collect((cursor) =>
			notion.retried('pages.properties', async () => {
				const response = await notion.client.pages.properties.retrieve({
					page_id: pageId,
					property_id: propertyId,
					page_size: 100,
					...cursor
				});
				if (response.object !== 'list') {
					throw new DataError('champ Notion inattendu', 'unexpected_property');
				}
				return response;
			})
		);
		return items.flatMap((item) => {
			if (item.type === 'relation') {
				return [{ id: item.relation.id }];
			}
			return item.type === 'people' ? [{ id: item.people.id }] : [];
		});
	}

	async function complete(page: PageObjectResponse): Promise<PageObjectResponse> {
		const properties: Properties = { ...page.properties };
		for (const name of LIST_FIELDS) {
			const property = properties[name];
			if (property && isTruncated(property)) {
				const all = await fullList(page.id, property.id);
				properties[name] = { ...property, [property.type]: all };
			}
		}
		return { ...page, properties };
	}

	/** Une alerte par page écartée, sans rien de son contenu. */
	async function skip(pageId: string, reason: string | undefined): Promise<undefined> {
		deps.logger.warn({ pageId, reason }, 'page Notion écartée');
		const error = new DataError('page Notion illisible', reason);
		await deps.alerter.alert({ source: 'notion', error, reference: pageId });
	}

	/** La tâche, ou rien et une alerte si la page ne se comprend pas. */
	async function readTask(page: PageObjectResponse): Promise<Task | undefined> {
		const task = toTask(await complete(page), deps);
		return 'unreadable' in task ? skip(page.id, task.unreadable) : task;
	}

	/** Dans une liste, une page refusée par Notion ne doit pas cacher les autres. */
	async function readListed(page: PageObjectResponse): Promise<Task | undefined> {
		try {
			return await readTask(page);
		} catch (error) {
			if (error instanceof DataError && !(error instanceof AccessError)) {
				return skip(page.id, error.code);
			}
			throw error;
		}
	}

	return { readTask, readListed };
}
