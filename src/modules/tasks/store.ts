/* Ce que le métier attend du stockage des tâches : seul un adaptateur connaît Notion. */

import type { Day, Due, Priority, Status, Task } from './domain/task.js';

export interface NewTask {
	readonly title: string;
	readonly description?: string;
	/** Le message Discord d'origine. */
	readonly sourceUrl?: string;
	readonly assigneeIds: readonly string[];
	readonly due?: Day;
	readonly priority?: Priority;
	readonly poleIds: readonly string[];
}

/** Seuls les champs donnés changent ; `null` vide l'échéance ou la priorité. */
export type TaskChanges = Partial<{
	readonly title: string;
	readonly status: Status;
	readonly assigneeIds: readonly string[];
	readonly due: Due | null;
	readonly priority: Priority | null;
	readonly poleIds: readonly string[];
}>;

export interface Named {
	readonly id: string;
	readonly name: string;
}

export interface TaskStore {
	/** Les noms manquants dans la base ; liste vide si tout va bien. */
	checkSchema(): Promise<string[]>;
	/** Sans les tâches « Archivée ». */
	listAll(): Promise<Task[]>;
	/** Avec les tâches « Archivée ». La date est arrondie à la minute côté stockage. */
	listChangedSince(date: Date): Promise<Task[]>;
	/** `undefined` si la tâche n'existe plus ou ne se lit pas. */
	get(id: string): Promise<Task | undefined>;
	/** Texte brut, 1000 caractères au plus. */
	getDescription(id: string): Promise<string>;
	/**
	 * Jamais relancée seule : après une `TransientError`, la tâche existe peut-être. Une
	 * `DataError` de code `created_unreadable` dit qu'elle existe, mais n'a pas pu être relue.
	 */
	create(task: NewTask): Promise<Task>;
	update(id: string, changes: TaskChanges): Promise<Task>;
	listPoles(): Promise<Named[]>;
	/** Les personnes seulement, sans les bots. */
	listMembers(): Promise<Named[]>;
}
