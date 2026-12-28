/*
 * La saisie d'un formulaire, gardée en mémoire le temps de la corriger, et sa
 * vérification. Son contenu ne va jamais dans les journaux.
 */

import { randomBytes } from 'node:crypto';
import { DataError } from '../../core/errors.js';
import type { Accounts } from './accounts.js';
import { dueDay, moveDue, parseDueDate } from './domain/dates.js';
import type { Day, Priority, Task } from './domain/task.js';
import type { Named, NewTask, TaskChanges } from './store.js';

/** Les maximums des formulaires ; 25 est celui de Discord pour un menu. */
export const LIMITS = { title: 200, description: 2000, assignees: 10, poles: 25 } as const;

const TTL_MS = 15 * 60_000;
const MAX_PER_OWNER = 5;

/** Ce que le formulaire de modification montre à l'ouverture. */
export interface Shown {
	readonly title: string;
	readonly assigneeDiscordIds: readonly string[];
	readonly dueText: string;
	readonly priority?: Priority;
	readonly poleIds: readonly string[];
}

export interface Draft extends Shown {
	/** Présent pour une modification. */
	readonly taskId?: string;
	readonly description?: string;
	readonly sourceUrl?: string;
	/** Identifiants Notion que le formulaire ne montre pas : ils restent sur la tâche. */
	readonly keptAssigneeIds?: readonly string[];
	readonly keptPoleIds?: readonly string[];
	/** Pour une modification : un champ égal à sa valeur ici n'a pas été changé. */
	readonly original?: Shown;
	/** Le titre de la tâche dépasse la limite : le formulaire n'en montre que le début. */
	readonly titleCut?: boolean;
}

export interface Drafts {
	/** Rend la clé du brouillon, à mettre dans l'identifiant d'un composant. */
	save(ownerId: string, draft: Draft): string;
	/** Une seule fois, à son auteur, dans les 15 minutes. */
	take(ownerId: string, key: string): Draft | undefined;
	/** Comme `take`, sans consommer : rouvrir un formulaire ne doit rien perdre. */
	read(ownerId: string, key: string): Draft | undefined;
}

interface Entry {
	readonly ownerId: string;
	readonly draft: Draft;
	readonly expiresAt: number;
}

export function createDrafts({ now }: { readonly now: () => Date }): Drafts {
	/** Dans l'ordre d'enregistrement : le premier est le plus ancien. */
	const entries = new Map<string, Entry>();

	/** Sans minuterie : le ménage se fait à chaque usage. */
	function purge(): void {
		const time = now().getTime();
		for (const [key, { expiresAt }] of entries) {
			if (expiresAt <= time) {
				entries.delete(key);
			}
		}
	}

	function read(ownerId: string, key: string): Draft | undefined {
		purge();
		const entry = entries.get(key);
		return entry?.ownerId === ownerId ? entry.draft : undefined;
	}

	return {
		read,
		save(ownerId, draft) {
			purge();
			const owned = [...entries].filter(([, entry]) => entry.ownerId === ownerId);
			for (const [key] of owned.slice(0, Math.max(0, owned.length - MAX_PER_OWNER + 1))) {
				entries.delete(key);
			}
			const key = randomBytes(12).toString('base64url');
			entries.set(key, { ownerId, draft, expiresAt: now().getTime() + TTL_MS });
			return key;
		},
		take(ownerId, key) {
			const draft = read(ownerId, key);
			if (draft) {
				entries.delete(key);
			}
			return draft;
		}
	};
}

/** Coupé à la limite, sans laisser la moitié d'un caractère. */
export const clip = (text: string, max: number): string =>
	text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '');

/** `AAAA-MM-JJ` vers `JJ/MM/AAAA`, que `parseDueDate` relit. */
const frenchDay = (day: Day): string => day.split('-').reverse().join('/');

/**
 * Le brouillon qui préremplit la modification d'une tâche. Ce que le formulaire ne
 * peut pas montrer est mis à part, pour ne pas le perdre.
 */
export function editDraft(
	task: Task,
	poles: readonly Named[],
	accounts: Pick<Accounts, 'discordIdOf'>
): Draft {
	const assigneeDiscordIds: string[] = [];
	const keptAssigneeIds: string[] = [];
	for (const notionId of task.assigneeIds) {
		const discordId = accounts.discordIdOf(notionId);
		if (discordId === undefined || assigneeDiscordIds.length === LIMITS.assignees) {
			keptAssigneeIds.push(notionId);
		} else {
			assigneeDiscordIds.push(discordId);
		}
	}
	const known = new Set(poles.map(({ id }) => id));
	const poleIds = task.poleIds.filter((id) => known.has(id)).slice(0, LIMITS.poles);
	const title = task.title.replace(/[\r\n]+/g, ' ').trim();
	const shown: Shown = {
		title: clip(title, LIMITS.title).trim(),
		assigneeDiscordIds,
		// Le jour de début : c'est lui qu'une modification déplace.
		dueText: task.due ? frenchDay(dueDay(task.due.start)) : '',
		...(task.priority !== undefined && { priority: task.priority }),
		poleIds
	};
	return {
		...shown,
		taskId: task.id,
		keptAssigneeIds,
		keptPoleIds: task.poleIds.filter((id) => !poleIds.includes(id)),
		original: shown,
		...(title.length > LIMITS.title && { titleCut: true })
	};
}

export type Checked =
	| { readonly ok: true; readonly task: NewTask }
	| {
			readonly ok: false;
			readonly reason: 'emptyTitle' | 'badDate' | 'unlinked';
			/** Identifiants Discord. */
			readonly unlinked: string[];
	  };

/** Lit une échéance sans refuser le passé. */
const anyDay = (text: string): Day | undefined => parseDueDate(text, '0000-01-01');

/** Le jour montré à l'ouverture reste accepté, même passé, quelle que soit son écriture. */
function dayFrom({ dueText, original }: Draft, today: Day): Day | undefined {
	const day = anyDay(dueText);
	const unchanged = day !== undefined && day === anyDay(original?.dueText ?? '');
	return unchanged ? day : parseDueDate(dueText, today);
}

export function checkDraft(
	draft: Draft,
	accounts: Pick<Accounts, 'notionIdOf'>,
	today: Day
): Checked {
	const linked: string[] = [];
	const unlinked: string[] = [];
	for (const discordId of draft.assigneeDiscordIds) {
		const notionId = accounts.notionIdOf(discordId);
		if (notionId === undefined) {
			unlinked.push(discordId);
		} else {
			linked.push(notionId);
		}
	}
	const title = draft.title.trim();
	if (title === '') {
		return { ok: false, reason: 'emptyTitle', unlinked };
	}
	const due = draft.dueText.trim() === '' ? undefined : dayFrom(draft, today);
	if (due === undefined && draft.dueText.trim() !== '') {
		return { ok: false, reason: 'badDate', unlinked };
	}
	if (unlinked.length > 0) {
		return { ok: false, reason: 'unlinked', unlinked };
	}
	const { description, sourceUrl, priority } = draft;
	return {
		ok: true,
		task: {
			title,
			...(description !== undefined && description.trim() !== '' && { description }),
			...(sourceUrl !== undefined && { sourceUrl }),
			assigneeIds: [...new Set([...linked, ...(draft.keptAssigneeIds ?? [])])],
			...(due !== undefined && { due }),
			...(priority !== undefined && { priority }),
			poleIds: [...new Set([...draft.poleIds, ...(draft.keptPoleIds ?? [])])]
		}
	};
}

const union = (...lists: (readonly string[])[]): Set<string> => new Set(lists.flat());

const sameSet = (one: Set<string>, other: Set<string>): boolean =>
	one.size === other.size && [...one].every((value) => other.has(value));

/**
 * Ce qu'une modification vérifiée doit envoyer : seulement ce qui diffère de ce que
 * le formulaire montrait à l'ouverture. `checked` vient de `checkDraft` sur le même
 * brouillon, `current` est la tâche relue juste avant d'écrire.
 */
export function editChanges(
	draft: Draft,
	checked: NewTask,
	current: Pick<Task, 'due'>
): TaskChanges {
	const { original, keptAssigneeIds = [], keptPoleIds = [] } = draft;
	if (!original) {
		throw new DataError("brouillon sans valeurs d'origine");
	}
	// Les pôles mis à part comptent des deux côtés : en mettre un à part ne change rien.
	const samePoles = sameSet(
		union(draft.poleIds, keptPoleIds),
		union(original.poleIds, keptPoleIds)
	);
	const sameAssignees = sameSet(
		union(draft.assigneeDiscordIds, keptAssigneeIds),
		union(original.assigneeDiscordIds, keptAssigneeIds)
	);
	const { title, assigneeIds, poleIds, due, priority } = checked;
	return {
		...(title !== original.title && { title }),
		...(!sameAssignees && { assigneeIds }),
		// Comparés en jours : la même date écrite autrement ne change rien.
		...(due !== anyDay(original.dueText) && {
			due: due === undefined ? null : moveDue(current.due, due)
		}),
		...(draft.priority !== original.priority && { priority: priority ?? null }),
		...(!samePoles && { poleIds })
	};
}
