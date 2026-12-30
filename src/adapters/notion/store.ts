/* Les tâches dans Notion. */

import { isFullBlock, isFullPage, type PageObjectResponse } from '@notionhq/client';
import type { Alerter } from '../../core/alerter.js';
import type { Config } from '../../core/config.js';
import { DataError } from '../../core/errors.js';
import type { Status, Task } from '../../modules/tasks/domain/task.js';
import type { TaskStore } from '../../modules/tasks/store.js';
import { createNotionClient, type NotionClient, type NotionDeps } from './client.js';
import { createDirectory } from './directory.js';
import {
	cut,
	FIELDS,
	newProperties,
	paragraphs,
	toProperties,
	type Vocabulary
} from './mapping.js';
import { collect, createReader } from './reading.js';

const ARCHIVED: Status = 'Archivée';
const DESCRIPTION_LIMIT = 1_000;

type Sources = Pick<
	NonNullable<Config['tasks']>,
	'notionToken' | 'tasksSourceId' | 'polesSourceId'
>;
type Deps = NotionDeps & Vocabulary & { alerter: Alerter };
type Filter = NonNullable<Parameters<NotionClient['client']['dataSources']['query']>[0]['filter']>;
type Reader = ReturnType<typeof createReader>;

/** Les identifiants s'écrivent avec ou sans tirets. */
const sameId = (one: string, other: string): boolean =>
	one.replaceAll('-', '').toLowerCase() === other.replaceAll('-', '').toLowerCase();

function createQueries(
	{ client, retried }: NotionClient,
	sourceId: string,
	readListed: Reader['readListed']
) {
	async function list(filter: Filter): Promise<Task[]> {
		const pages = await collect((cursor) =>
			retried('dataSources.query', () =>
				client.dataSources.query({
					data_source_id: sourceId,
					filter_properties: Object.values(FIELDS),
					result_type: 'page',
					page_size: 100,
					filter,
					...cursor
				})
			)
		);
		const tasks: Task[] = [];
		for (const page of pages.filter(isFullPage)) {
			const task = await readListed(page);
			if (task) {
				tasks.push(task);
			}
		}
		return tasks;
	}

	/** La page, si elle existe encore dans la base des tâches. */
	async function find(id: string): Promise<PageObjectResponse | undefined> {
		let page;
		try {
			page = await retried('pages.retrieve', () => client.pages.retrieve({ page_id: id }));
		} catch (error) {
			if (error instanceof DataError && error.code === 'object_not_found') {
				return undefined;
			}
			throw error;
		}
		if (!isFullPage(page) || page.in_trash || page.is_archived) {
			return undefined;
		}
		const { parent } = page;
		const ours = parent.type === 'data_source_id' && sameId(parent.data_source_id, sourceId);
		return ours ? page : undefined;
	}

	return { list, find };
}

function createDescriptions({ client, retried }: NotionClient) {
	/** Le texte d'un bloc, ou rien s'il n'en porte pas. */
	function blockText(block: object): string | undefined {
		if (!('type' in block) || typeof block.type !== 'string') {
			return undefined;
		}
		const content = (block as Record<string, unknown>)[block.type] as
			{ rich_text?: readonly { plain_text: string }[] } | undefined;
		return content?.rich_text?.map((text) => text.plain_text).join('');
	}

	const join = (blocks: readonly object[]): string =>
		blocks
			.map(blockText)
			.filter((text) => text !== undefined)
			.join('\n');

	return async function getDescription(id: string): Promise<string> {
		const blocks = await collect(
			(cursor) =>
				retried('blocks.children', () =>
					client.blocks.children.list({ block_id: id, page_size: 100, ...cursor })
				),
			(all) => join(all.filter(isFullBlock)).length >= DESCRIPTION_LIMIT
		);
		return cut(join(blocks.filter(isFullBlock)), DESCRIPTION_LIMIT);
	};
}

export function createNotionStore(config: Sources, deps: Deps): TaskStore {
	const notion = createNotionClient(config.notionToken, deps);
	const { client } = notion;
	const { readTask, readListed } = createReader(notion, deps);
	const { list, find } = createQueries(notion, config.tasksSourceId, readListed);

	/** Après une écriture, une page illisible est une erreur, pas une absence. */
	async function written(page: object): Promise<Task> {
		const full = page as PageObjectResponse;
		const task = 'properties' in full ? await readTask(full) : undefined;
		if (!task) {
			throw new DataError('page Notion illisible', 'unreadable_page');
		}
		return task;
	}

	return {
		...createDirectory(notion, config, deps),
		listAll: () => list({ property: FIELDS.status, status: { does_not_equal: ARCHIVED } }),
		listChangedSince: (date) =>
			list({
				timestamp: 'last_edited_time',
				last_edited_time: { on_or_after: date.toISOString() }
			}),

		async get(id) {
			const page = await find(id);
			return page && readTask(page);
		},

		getDescription: createDescriptions(notion),

		async create(task) {
			const page = await notion.once('pages.create', () =>
				client.pages.create({
					parent: { type: 'data_source_id', data_source_id: config.tasksSourceId },
					properties: newProperties(task),
					children: paragraphs(task.description, task.sourceUrl)
				})
			);
			try {
				return await written(page);
			} catch (cause) {
				// La page existe : l'erreur ne doit pas passer pour un refus de la créer.
				const error = new DataError('tâche créée mais illisible', 'created_unreadable');
				throw Object.assign(error, { pageId: page.id, cause });
			}
		},

		async update(id, changes) {
			const page = await notion.retried('pages.update', () =>
				client.pages.update({ page_id: id, properties: toProperties(changes) })
			);
			return written(page);
		}
	};
}
