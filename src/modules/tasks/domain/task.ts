/** Les dix statuts de la base Notion, sous leur nom exact. */
export const STATUSES = [
	'Pas commencée',
	'En pause',
	'Rediger',
	'Bloquée',
	'En attente',
	'En cours',
	'En validation',
	'Terminée',
	'Annulée',
	'Archivée'
] as const;

/** Les priorités Notion, de la moins à la plus pressante. */
export const PRIORITIES = ['Basse', 'Moyenne', 'Haute', 'Urgente'] as const;

export type Status = (typeof STATUSES)[number];
export type Priority = (typeof PRIORITIES)[number];

/** Un jour à Paris, au format `AAAA-MM-JJ`. */
export type Day = string;

/** Une échéance Notion : valeurs ISO, heure comprise s'il y en a une. */
export interface Due {
	readonly start: string;
	readonly end?: string;
}

export interface Task {
	readonly id: string;
	readonly url: string;
	readonly title: string;
	readonly status: Status;
	/** Identifiants Notion. */
	readonly assigneeIds: readonly string[];
	readonly due?: Due;
	readonly priority?: Priority;
	readonly poleIds: readonly string[];
	readonly parentId?: string;
	readonly subtaskIds: readonly string[];
	readonly blockedByIds: readonly string[];
}

const CLOSED: ReadonlySet<Status> = new Set<Status>(['Terminée', 'Annulée', 'Archivée']);

export function isOpen(status: Status): boolean {
	return !CLOSED.has(status);
}
