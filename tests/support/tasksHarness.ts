/* Le cache et les actions des tâches, branchés sur des doubles en mémoire. */

import { vi } from 'vitest';
import type { Alerter } from '../../src/core/alerter.js';
import type { AuditEntry, AuditLog } from '../../src/core/audit.js';
import type { Logger } from '../../src/core/logger.js';
import { createTaskCache } from '../../src/modules/tasks/cache.js';
import type { Task } from '../../src/modules/tasks/domain/task.js';
import { createTaskService } from '../../src/modules/tasks/service.js';
import { createMemoryRepository } from './memoryRepository.js';
import { createMemoryStore } from './memoryStore.js';

export function createTasksHarness(initial: readonly Task[] = []) {
	const clock = { now: new Date('2026-12-28T12:00:00Z') };
	const now = () => clock.now;
	const store = createMemoryStore(now, initial);
	const repository = createMemoryRepository();
	const completions = {
		...repository.completions,
		seen: vi.fn(repository.completions.seen),
		forget: vi.fn(repository.completions.forget),
		dueBefore: vi.fn(repository.completions.dueBefore)
	};
	const warn = vi.fn();
	const info = vi.fn();
	const logger = { warn, info, error: vi.fn(), debug: vi.fn() } as unknown as Logger;
	const alert = vi.fn<Alerter['alert']>(() => Promise.resolve());
	const entries: AuditEntry[] = [];
	const audit: AuditLog = {
		record: (entry) => {
			entries.push(entry);
			return Promise.resolve();
		}
	};
	const watched = { now, logger, alerter: { alert } };
	const cache = createTaskCache({ ...watched, store, completions });
	const service = createTaskService({ ...watched, store, cache, audit });
	const changes: string[][] = [];
	cache.onChange((poleIds) => {
		changes.push([...poleIds].sort());
	});
	/** Avance l'horloge. */
	const wait = (minutes: number): Date => {
		clock.now = new Date(clock.now.getTime() + minutes * 60_000);
		return clock.now;
	};
	/** Une minute plus tard, une lecture des changements. */
	const later = (): Promise<void> => {
		wait(1);
		return cache.refresh();
	};
	return {
		clock,
		wait,
		later,
		store,
		completions,
		warn,
		info,
		alert,
		entries,
		audit,
		cache,
		service,
		changes
	};
}
