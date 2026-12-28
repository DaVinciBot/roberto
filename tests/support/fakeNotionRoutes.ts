/* Les routes du faux Notion : tout ce qui n'est pas prévu est refusé. */

import {
	plain,
	POLES_SOURCE,
	propertyValue,
	Refused,
	TASKS_SOURCE,
	type FakePage,
	type FakeRequest,
	type NotionState,
	type SchemaProperty,
	type Value
} from './fakeNotionData.js';

type Input = Record<string, unknown>;

function check(condition: unknown, code = 'validation_error', status = 400): asserts condition {
	if (!condition) {
		throw new Refused(status, code);
	}
}

const only = (object: object, keys: readonly string[]): void => {
	check(Object.keys(object).every((key) => keys.includes(key)));
};

const POLE_SCHEMA: Record<string, SchemaProperty> = { Nom: { id: 'title', type: 'title' } };

function paginate<T>(all: readonly T[], size: unknown, cursor: unknown) {
	const pageSize = size === undefined || size === null ? 100 : Number(size);
	check(pageSize >= 1 && pageSize <= 100);
	const start = typeof cursor === 'string' ? Number(cursor.replace('curseur-', '')) : 0;
	check(Number.isInteger(start));
	const end = start + pageSize;
	const more = end < all.length;
	return {
		object: 'list',
		results: all.slice(start, end),
		has_more: more,
		next_cursor: more ? `curseur-${String(end)}` : null
	};
}

function schemaOf(state: NotionState, sourceId: string): Record<string, SchemaProperty> {
	check(sourceId === TASKS_SOURCE || sourceId === POLES_SOURCE, 'object_not_found', 404);
	return sourceId === TASKS_SOURCE ? state.schema : POLE_SCHEMA;
}

function pageResponse(state: NotionState, page: FakePage, wanted?: readonly string[]) {
	const properties = Object.entries(schemaOf(state, page.sourceId))
		.filter(([name, { id }]) => !wanted || wanted.includes(name) || wanted.includes(id))
		.map(([name, property]) => [name, propertyValue(property, page.values[name])]);
	return {
		object: 'page',
		id: page.id,
		url: `https://notion.example.test/${page.id.replaceAll('-', '')}`,
		in_trash: page.inTrash,
		is_archived: page.isArchived,
		last_edited_time: page.lastEdited,
		parent: { type: 'data_source_id', data_source_id: page.sourceId, database_id: page.sourceId },
		properties: Object.fromEntries(properties) as Input
	};
}

function matches(state: NotionState, page: FakePage, filter: Input | undefined): boolean {
	if (filter === undefined) {
		return true;
	}
	if ('timestamp' in filter) {
		only(filter, ['timestamp', 'last_edited_time']);
		check(filter.timestamp === 'last_edited_time');
		const { on_or_after: from } = filter.last_edited_time as { on_or_after?: string };
		check(from !== undefined);
		return Date.parse(page.lastEdited) >= Date.parse(from);
	}
	only(filter, ['property', 'status']);
	const property = state.schema[filter.property as string];
	check(property?.type === 'status');
	const { does_not_equal: excluded } = filter.status as { does_not_equal?: string };
	check(excluded !== undefined && property.options?.includes(excluded));
	return page.values[filter.property as string] !== excluded;
}

function query(state: NotionState, sourceId: string, request: FakeRequest) {
	const schema = schemaOf(state, sourceId);
	const body = request.body ?? {};
	only(body, ['filter', 'page_size', 'start_cursor', 'result_type']);
	check([...request.query.keys()].every((key) => key === 'filter_properties'));
	const asked = request.query.getAll('filter_properties');
	const known = Object.entries(schema).flatMap(([name, { id }]) => [name, id]);
	check(asked.every((name) => known.includes(name)));
	// Version 2026-12-01 : sans `filter_properties`, seul le titre.
	const wanted = asked.length > 0 ? asked : ['title'];
	const found = [...state.pages.values()].filter(
		(page) =>
			page.sourceId === sourceId &&
			!page.inTrash &&
			!page.isArchived &&
			matches(state, page, body.filter as Input | undefined)
	);
	const capped = found.slice(0, state.queryLimit);
	const answer = paginate(capped, body.page_size, body.start_cursor);
	return {
		...answer,
		results: answer.results.map((page) => pageResponse(state, page, wanted)),
		...(found.length > capped.length && {
			request_status: { type: 'incomplete', incomplete_reason: 'query_result_limit_reached' }
		})
	};
}

function checkText(items: unknown): string {
	check(Array.isArray(items) && items.length <= 100);
	return (items as { type: string; text: { content: string; link?: { url: string } } }[])
		.map((item) => {
			only(item, ['type', 'text']);
			check(item.type === 'text' && item.text.content.length <= 2000);
			return item.text.content;
		})
		.join('');
}

function ids(items: unknown): string[] {
	check(Array.isArray(items) && items.length <= 100);
	return (items as { id: string }[]).map((item) => {
		only(item, ['id']);
		return item.id;
	});
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;

function checkDate(value: unknown): Value {
	if (value === null) {
		return null;
	}
	const date = value as { start: string; end?: string | null; time_zone?: string | null };
	only(date, ['start', 'end', 'time_zone']);
	check(ISO_DATE.test(date.start));
	check(date.end === undefined || date.end === null || ISO_DATE.test(date.end));
	return date;
}

/** Les personnes et les pages citées doivent exister. */
function checkTargets(state: NotionState, type: string, targets: string[]): string[] {
	const exists = (id: string) =>
		type === 'relation'
			? state.pages.has(id)
			: state.users.some((user) => user.id === id && user.type === 'person');
	check(targets.every(exists));
	return targets;
}

/** La valeur écrite, ramenée à sa forme en mémoire. */
function written(state: NotionState, property: SchemaProperty, input: Input): Value {
	const { type } = property;
	check(type !== 'multi_select');
	only(input, [type]);
	const value = input[type];
	switch (type) {
		case 'title':
			return checkText(value);
		case 'people':
		case 'relation':
			return checkTargets(state, type, ids(value));
		case 'date':
			return checkDate(value);
		default: {
			if (value === null && type === 'select') {
				return null;
			}
			const { name } = value as { name: string };
			check(property.options?.includes(name));
			return name;
		}
	}
}

function writeValues(state: NotionState, page: FakePage, properties: unknown): void {
	const entries = Object.entries(properties as Record<string, Input>).map(([name, input]) => {
		const property = state.schema[name];
		check(property);
		return [name, written(state, property, input)] as const;
	});
	page.values = { ...page.values, ...Object.fromEntries(entries) };
	page.lastEdited = state.now().toISOString();
}

function createPage(state: NotionState, body: Input) {
	only(body, ['parent', 'properties', 'children']);
	const parent = body.parent as { type: string; data_source_id: string };
	check(parent.type === 'data_source_id' && parent.data_source_id === TASKS_SOURCE);
	const children = (body.children ?? []) as Input[];
	check(children.length <= 100);
	for (const block of children) {
		only(block, ['type', 'paragraph']);
		checkText((block.paragraph as Input).rich_text);
	}
	const page: FakePage = {
		id: state.nextId(),
		sourceId: TASKS_SOURCE,
		inTrash: false,
		isArchived: false,
		lastEdited: state.now().toISOString(),
		values: { Status: 'Pas commencée' },
		blocks: children
	};
	writeValues(state, page, body.properties);
	state.pages.set(page.id, page);
	return pageResponse(state, page);
}

function pageOf(state: NotionState, id: string): FakePage {
	const page = state.pages.get(id);
	check(page, 'object_not_found', 404);
	return page;
}

function propertyItems(
	state: NotionState,
	page: FakePage,
	propertyId: string,
	search: URLSearchParams
) {
	const entry = Object.entries(state.schema).find(([, { id }]) => id === propertyId);
	check(entry, 'object_not_found', 404);
	const [name, { type }] = entry;
	check(type === 'people' || type === 'relation');
	const values = (page.values[name] ?? []) as string[];
	const items = values.map((id) => ({ object: 'property_item', type, [type]: { id } }));
	return paginate(items, search.get('page_size'), search.get('start_cursor'));
}

function blockList(page: FakePage, search: URLSearchParams) {
	const blocks = page.blocks.map((block, index) => {
		const type = block.type as string;
		const content = block[type] as { rich_text?: { text: { content: string } }[] };
		const rich = content.rich_text?.map((item) => plain(item.text.content));
		return {
			object: 'block',
			id: `${page.id}-${String(index)}`,
			type,
			has_children: false,
			[type]: rich ? { ...content, rich_text: rich } : content
		};
	});
	return paginate(blocks, search.get('page_size'), search.get('start_cursor'));
}

function retrieveSource(state: NotionState, sourceId: string) {
	const properties = Object.entries(schemaOf(state, sourceId)).map(
		([name, { id, type, options }]) => {
			const config = options ? { options: options.map((option) => ({ name: option })) } : {};
			return [name, { id, name, type, [type]: config }];
		}
	);
	return {
		object: 'data_source',
		id: sourceId,
		properties: Object.fromEntries(properties) as Input
	};
}

export function createRoutes(state: NotionState) {
	return (request: FakeRequest): unknown => {
		const { method, path, query: search, body } = request;
		const [root = '', id = '', sub = '', leaf = ''] = path.split('/').map(decodeURIComponent);
		const route = `${method} ${root}${id && '/:id'}${sub && `/${sub}`}${leaf && '/:leaf'}`;
		switch (route) {
			case 'GET data_sources/:id':
				return retrieveSource(state, id);
			case 'POST data_sources/:id/query':
				return query(state, id, request);
			case 'POST pages':
				return createPage(state, body ?? {});
			case 'GET pages/:id':
				return pageResponse(state, pageOf(state, id));
			case 'PATCH pages/:id': {
				const page = pageOf(state, id);
				only(body ?? {}, ['properties']);
				check(!page.inTrash);
				writeValues(state, page, body?.properties);
				return pageResponse(state, page);
			}
			case 'GET pages/:id/properties/:leaf':
				return propertyItems(state, pageOf(state, id), encodeURIComponent(leaf), search);
			case 'GET blocks/:id/children':
				return blockList(pageOf(state, id), search);
			case 'GET users':
				return paginate(
					state.users.map(({ id: user, type, name, email }) => ({
						object: 'user',
						id: user,
						type,
						name,
						...(type === 'person' ? { person: { email } } : { bot: {} })
					})),
					search.get('page_size'),
					search.get('start_cursor')
				);
			default:
				throw new Refused(400, 'invalid_request_url');
		}
	};
}
