/* La base elle-même : son schéma, les pôles et les membres. */

import { isFullPage, isFullUser } from '@notionhq/client';
import type { Named, TaskStore } from '../../modules/tasks/store.js';
import type { NotionClient } from './client.js';
import { FIELD_TYPES, FIELDS, type Vocabulary } from './mapping.js';
import { collect } from './reading.js';

interface SourceProperty {
	readonly type: string;
	readonly status?: { readonly options: readonly { readonly name: string }[] };
	readonly select?: { readonly options: readonly { readonly name: string }[] };
}

/** Les champs absents ou du mauvais type, puis les statuts et priorités absents. */
function missing(
	properties: Readonly<Record<string, SourceProperty>>,
	{ statuses, priorities }: Vocabulary
): string[] {
	const fields = Object.entries(FIELD_TYPES)
		.filter(([name, type]) => properties[name]?.type !== type)
		.map(([name]) => name);
	const options = (
		field: string,
		wanted: readonly string[],
		found: SourceProperty['select']
	): string[] => {
		const names = new Set(found?.options.map((option) => option.name));
		// Un champ absent ou faux est déjà nommé : inutile d'énumérer ses options.
		return fields.includes(field)
			? []
			: wanted.filter((name) => !names.has(name)).map((name) => `${field} : ${name}`);
	};
	return [
		...fields,
		...options(FIELDS.status, statuses, properties[FIELDS.status]?.status),
		...options(FIELDS.priority, priorities, properties[FIELDS.priority]?.select)
	];
}

export function createDirectory(
	{ client, retried }: NotionClient,
	sources: { readonly tasksSourceId: string; readonly polesSourceId: string },
	vocabulary: Vocabulary
): Pick<TaskStore, 'checkSchema' | 'listPoles' | 'listMembers'> {
	return {
		async checkSchema() {
			const source = await retried('dataSources.retrieve', () =>
				client.dataSources.retrieve({ data_source_id: sources.tasksSourceId })
			);
			// Une réponse partielle, sans schéma, ne doit pas passer pour une base conforme.
			return missing('properties' in source ? source.properties : {}, vocabulary);
		},

		async listPoles() {
			// Sans `filter_properties`, une requête ne rend que le titre : c'est ce qu'il faut.
			const pages = await collect((cursor) =>
				retried('dataSources.query', () =>
					client.dataSources.query({
						data_source_id: sources.polesSourceId,
						page_size: 100,
						...cursor
					})
				)
			);
			return pages.filter(isFullPage).map((page): Named => {
				const title = Object.values(page.properties).find((field) => field.type === 'title');
				return {
					id: page.id,
					name: title?.title.map((text) => text.plain_text).join('') ?? ''
				};
			});
		},

		async listMembers() {
			const users = await collect((cursor) =>
				retried('users.list', () => client.users.list({ page_size: 100, ...cursor }))
			);
			return users
				.filter((user) => isFullUser(user) && user.type === 'person')
				.map((user): Named => ({
					id: user.id,
					name: ('name' in user ? user.name : null) ?? user.id
				}));
		}
	};
}
