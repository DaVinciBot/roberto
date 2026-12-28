import { vi } from 'vitest';
import { createNotionStore } from '../../../src/adapters/notion/store.js';
import type { Alerter } from '../../../src/core/alerter.js';
import { PRIORITIES, STATUSES } from '../../../src/modules/tasks/domain/task.js';
import { createFakeNotion, POLES_SOURCE, TASKS_SOURCE, TOKEN } from '../../support/fakeNotion.js';
import { captureLogger } from '../support.js';

export function setup(fetch?: typeof globalThis.fetch, tasksSourceId = TASKS_SOURCE) {
	const notion = createFakeNotion();
	const alert = vi.fn<Alerter['alert']>(() => Promise.resolve());
	const sleep = vi.fn<(ms: number) => Promise<void>>(() => Promise.resolve());
	const { logger, entries, output } = captureLogger();
	const store = createNotionStore(
		{ notionToken: TOKEN, tasksSourceId, polesSourceId: POLES_SOURCE },
		{
			logger,
			alerter: { alert },
			fetch: fetch ?? notion.fetch,
			sleep,
			statuses: STATUSES,
			priorities: PRIORITIES
		}
	);
	return { notion, store, alert, sleep, entries, output };
}
