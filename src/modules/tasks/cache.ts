/*
 * Les tâches non archivées, en mémoire. Les lectures passent une à une ; une tâche écrite
 * ou retirée pendant une lecture garde son état, plus récent que la réponse.
 */

import type { Alerter } from '../../core/alerter.js';
import { DataError, describeError, TransientError } from '../../core/errors.js';
import { newReference } from '../../core/reference.js';
import { createCompletionLog, type CompletionDeps } from './completionLog.js';
import { sameTask } from './domain/changes.js';
import type { Task } from './domain/task.js';
import { createListeners } from './listeners.js';
import type { Named, TaskStore } from './store.js';

/** Notion arrondit les dates à la minute : la lecture suivante recouvre la précédente. */
const OVERLAP_MS = 120_000;

export interface TaskCache {
	/** Relit tout. Seul le premier chargement rejette quand Notion est en panne. */
	load(): Promise<void>;
	/** Relit les changements ; les pages à la corbeille restent jusqu'au prochain `load`. */
	refresh(): Promise<void>;
	all(): readonly Task[];
	get(id: string): Task | undefined;
	put(task: Task): void;
	remove(id: string): void;
	poles(): readonly Named[];
	members(): readonly Named[];
	/** Le début de la dernière lecture réussie. */
	readonly updatedAt: Date;
	/** Le début du dernier `load` réussi. */
	readonly loadedAt: Date | undefined;
	/**
	 * La dernière lecture a échoué. Pendant un passage, un échec n'est montré qu'à sa fin ;
	 * un retour de Notion l'est aussitôt.
	 */
	readonly stale: boolean;
	/** Plusieurs lectures en un passage : un aller-retour de `stale` ne se voit pas. */
	pass(run: () => Promise<void>): Promise<void>;
	/** Reçoit les anciens et les nouveaux pôles des tâches changées. */
	onChange(listener: (poleIds: ReadonlySet<string>) => void): void;
	/** Prévenu quand `stale` change. */
	onStaleChange(listener: () => void): void;
}

type CacheDeps = CompletionDeps & { readonly store: TaskStore; readonly alerter: Alerter };

/** Applique une lecture réussie et note les pôles touchés. */
type Commit = (changed: Set<string>) => void;

function createEntries(deps: CacheDeps) {
	const tasks = new Map<string, Task>();
	const completions = createCompletionLog(deps);
	const listeners = createListeners<[ReadonlySet<string>]>(
		deps.logger,
		'tâches : abonné aux changements en échec'
	);

	/** Sans `task`, ou archivée, elle sort du cache. */
	function apply(id: string, task: Task | undefined, changed: Set<string>): void {
		const next = task?.status === 'Archivée' ? undefined : task;
		const previous = tasks.get(id);
		// Gardée même sans changement : l'ordre des pôles compte pour les rappels.
		if (next) {
			tasks.set(id, next);
		} else {
			tasks.delete(id);
		}
		if (previous && next ? sameTask(previous, next) : previous === next) {
			return;
		}
		for (const poleId of [...(previous?.poleIds ?? []), ...(next?.poleIds ?? [])]) {
			changed.add(poleId);
		}
		completions.track(id, previous?.status, next?.status);
	}

	function notify(changed: ReadonlySet<string>): void {
		if (changed.size > 0) {
			listeners.emit(changed);
		}
	}

	return { tasks, completions, listeners, apply, notify };
}

interface Snapshot {
	poles: readonly Named[];
	members: readonly Named[];
	updatedAt: Date;
	loadedAt: Date | undefined;
	stale: boolean;
}

type Entries = ReturnType<typeof createEntries>;

interface ReadContext {
	readonly deps: CacheDeps;
	readonly entries: Entries;
	readonly snapshot: Snapshot;
	/** Les tâches écrites depuis le départ de la lecture en cours. */
	readonly written: Set<string>;
}

function createFetches({ deps: { store }, entries, snapshot, written }: ReadContext) {
	const { tasks, apply } = entries;

	async function fetchAll(startedAt: Date): Promise<Commit> {
		const reads = [store.listAll(), store.listPoles(), store.listMembers()] as const;
		// Aucune lecture ne doit survivre à la suivante, même après un échec.
		await Promise.allSettled(reads);
		const [list, poles, members] = await Promise.all(reads);
		return (changed) => {
			const read = new Map(list.map((task) => [task.id, task]));
			for (const id of new Set([...tasks.keys(), ...read.keys()])) {
				if (!written.has(id)) {
					apply(id, read.get(id), changed);
				}
			}
			Object.assign(snapshot, { poles, members, loadedAt: startedAt });
			// Rouverte, retirée ou illisible pendant l'arrêt : sa fin notée ne vaut plus.
			entries.completions.reconcile((id) => tasks.get(id)?.status === 'Terminée');
		};
	}

	async function fetchChanged(): Promise<Commit> {
		const since = new Date(snapshot.updatedAt.getTime() - OVERLAP_MS);
		const list = await store.listChangedSince(since);
		return (changed) => {
			for (const task of list.filter(({ id }) => !written.has(id))) {
				apply(task.id, task, changed);
			}
		};
	}

	return { fetchAll, fetchChanged };
}

/**
 * Au journal et aux mainteneurs, avec la même référence (ADR 0007), une fois par sorte
 * d'erreur dans une panne ; puis sa fin, au journal.
 */
function createReport({ logger, alerter }: CacheDeps) {
	const reported = new Set<string>();

	return {
		failed(error: unknown): void {
			const described = describeError(error);
			const kind = `${described.name}|${String(described.code)}`;
			if (reported.has(kind)) {
				return;
			}
			reported.add(kind);
			const reference = newReference();
			logger.warn({ reference, err: described }, 'tâches : lecture de Notion en échec');
			// Sans l'attendre : la lecture suivante n'a pas à patienter.
			void alerter.alert({ source: 'tasks/lecture', error, reference }).catch(() => undefined);
		},
		ended(): void {
			if (reported.size > 0) {
				reported.clear();
				logger.info('tâches : lecture de Notion rétablie');
			}
		}
	};
}

/** L'état des lectures : périmé ou non, et la panne signalée. */
function createOutage(deps: CacheDeps, snapshot: Snapshot) {
	const report = createReport(deps);
	let loadFailing = false;

	return {
		/** Une lecture par minute réussie ne clôt pas la panne du chargement complet. */
		succeeded: (full: boolean): void => {
			loadFailing &&= !full;
			if (!loadFailing) {
				report.ended();
			}
			snapshot.stale = false;
		},
		/**
		 * Les erreurs de Notion sont gardées pour soi, sauf au premier chargement : le
		 * démarrage raté alerte déjà.
		 */
		failed: (error: unknown, full: boolean, mayReject: boolean): void => {
			loadFailing ||= full;
			snapshot.stale = true;
			if (mayReject || !(error instanceof TransientError || error instanceof DataError)) {
				throw error;
			}
			report.failed(error);
		}
	};
}

/**
 * `stale` tel qu'on le voit du dehors : un aller-retour au cours d'un passage ne se voit
 * pas. Le retour de Notion, lui, s'annonce aussitôt, avant les changements qu'il apporte.
 */
function createStaleness(logger: CacheDeps['logger'], snapshot: Snapshot) {
	const listeners = createListeners<[]>(logger, "tâches : abonné à l'état des lectures en échec");
	let announced = snapshot.stale;
	let passes = 0;

	function announce(): void {
		if (snapshot.stale !== announced && (passes === 0 || !snapshot.stale)) {
			announced = snapshot.stale;
			listeners.emit();
		}
	}

	async function pass(run: () => Promise<void>): Promise<void> {
		passes += 1;
		try {
			await run();
		} finally {
			passes -= 1;
			announce();
		}
	}

	return { announce, pass, current: () => announced, onChange: listeners.add };
}

function createReads(context: ReadContext, announce: () => void) {
	const { deps, entries, snapshot, written } = context;
	const { fetchAll, fetchChanged } = createFetches(context);
	let queue = Promise.resolve();
	const { succeeded, failed } = createOutage(deps, snapshot);
	/** `full` : un chargement complet ; `mayReject` : le premier. */
	async function read(
		startedAt: Date,
		fetch: () => Promise<Commit>,
		{ full, mayReject = false }: { full: boolean; mayReject?: boolean }
	): Promise<void> {
		written.clear();
		entries.completions.flush();
		let commit: Commit;
		try {
			commit = await fetch();
		} catch (error) {
			try {
				failed(error, full, mayReject);
			} finally {
				announce();
			}
			return;
		}
		const changed = new Set<string>();
		commit(changed);
		if (startedAt > snapshot.updatedAt) {
			snapshot.updatedAt = startedAt;
		}
		succeeded(full);
		// L'état d'abord : les abonnés aux changements liraient sinon l'ancien.
		announce();
		entries.notify(changed);
	}

	function inTurn(run: () => Promise<void>): Promise<void> {
		const result = queue.then(run);
		queue = result.catch(() => undefined);
		return result;
	}

	// L'heure est prise au départ réel de la lecture, pas à sa mise en file.
	return {
		load: (): Promise<void> =>
			inTurn(() => {
				const startedAt = deps.now();
				const mayReject = snapshot.loadedAt === undefined;
				return read(startedAt, () => fetchAll(startedAt), { full: true, mayReject });
			}),
		// Sans chargement réussi, il n'y a rien à compléter : tout est relu.
		refresh: (): Promise<void> =>
			inTurn(() => {
				const startedAt = deps.now();
				return snapshot.loadedAt
					? read(startedAt, fetchChanged, { full: false })
					: read(startedAt, () => fetchAll(startedAt), { full: true });
			})
	};
}

export function createTaskCache(deps: CacheDeps): TaskCache {
	const entries = createEntries(deps);
	const { tasks, listeners, apply, notify } = entries;
	const snapshot: Snapshot = {
		poles: [],
		members: [],
		updatedAt: new Date(0),
		loadedAt: undefined,
		stale: false
	};
	const written = new Set<string>();
	const staleness = createStaleness(deps.logger, snapshot);
	const context = { deps, entries, snapshot, written };
	const { load, refresh } = createReads(context, staleness.announce);

	function write(id: string, task: Task | undefined): void {
		written.add(id);
		const changed = new Set<string>();
		apply(id, task, changed);
		notify(changed);
	}

	return {
		load,
		refresh,
		all: () => [...tasks.values()],
		get: (id) => tasks.get(id),
		put: (task) => {
			write(task.id, task);
		},
		remove: (id) => {
			write(id, undefined);
		},
		poles: () => snapshot.poles,
		members: () => snapshot.members,
		get updatedAt() {
			return snapshot.updatedAt;
		},
		get loadedAt() {
			return snapshot.loadedAt;
		},
		get stale() {
			return staleness.current();
		},
		pass: staleness.pass,
		onChange: listeners.add,
		onStaleChange: staleness.onChange
	};
}
