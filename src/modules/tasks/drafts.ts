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
	/** À l'ouverture : le compte Notion de chaque assigné montré, par identifiant Discord. */
	readonly openedAssignees?: Readonly<Record<string, string>>;
	/** Les pôles mis à part à l'ouverture. */
	readonly openedKeptPoleIds?: readonly string[];
	/** Pour une modification : un champ égal à sa valeur ici n'a pas été changé. */
	readonly original?: Shown;
	/** La personne l'a envoyée : c'est la dernière qu'on évince. */
	readonly submitted?: boolean;
	/** Le titre de la tâche dépasse la limite : le formulaire n'en montre que le début. */
	readonly titleCut?: boolean;
}

export interface Drafts {
	/** Rend la clé du brouillon, à mettre dans l'identifiant d'un composant. */
	save(ownerId: string, draft: Draft): string;
	/** Une seule fois, à son auteur, dans les 15 minutes. */
	take(ownerId: string, key: string): Draft | undefined;
	/**
	 * Comme `take`, sans consommer : rouvrir un formulaire ne doit rien perdre. Les
	 * 15 minutes repartent, sinon un envoi tardif perdrait ce que le formulaire ne montre pas.
	 */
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

	function owned(ownerId: string, key: string): Draft | undefined {
		purge();
		const entry = entries.get(key);
		return entry?.ownerId === ownerId ? entry.draft : undefined;
	}

	/** Remis en dernier : le plus ancien reste le premier à partir. */
	function keep(key: string, ownerId: string, draft: Draft): void {
		entries.delete(key);
		entries.set(key, { ownerId, draft, expiresAt: now().getTime() + TTL_MS });
	}

	return {
		read(ownerId, key) {
			const draft = owned(ownerId, key);
			if (draft) {
				keep(key, ownerId, draft);
			}
			return draft;
		},
		save(ownerId, draft) {
			purge();
			const theirs = [...entries].filter(([, entry]) => entry.ownerId === ownerId);
			// Les formulaires jamais envoyés partent d'abord, les plus anciens en tête.
			theirs.sort(
				([, one], [, other]) =>
					Number(one.draft.submitted ?? false) - Number(other.draft.submitted ?? false)
			);
			for (const [key] of theirs.slice(0, Math.max(0, theirs.length - MAX_PER_OWNER + 1))) {
				entries.delete(key);
			}
			const key = randomBytes(12).toString('base64url');
			keep(key, ownerId, draft);
			return key;
		},
		take(ownerId, key) {
			const draft = owned(ownerId, key);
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
	const openedAssignees: Record<string, string> = {};
	const keptAssigneeIds: string[] = [];
	for (const notionId of task.assigneeIds) {
		const discordId = accounts.discordIdOf(notionId);
		if (discordId === undefined || assigneeDiscordIds.length === LIMITS.assignees) {
			keptAssigneeIds.push(notionId);
		} else {
			assigneeDiscordIds.push(discordId);
			openedAssignees[discordId] = notionId;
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
	const keptPoleIds = task.poleIds.filter((id) => !poleIds.includes(id));
	return {
		...shown,
		taskId: task.id,
		keptAssigneeIds,
		keptPoleIds,
		openedAssignees,
		openedKeptPoleIds: keptPoleIds,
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

/** La liste actuelle, moins les retraits et plus les ajouts de la personne. */
function merged(
	current: readonly string[],
	removed: ReadonlySet<string>,
	added: readonly string[]
): string[] {
	return [...new Set([...current.filter((id) => !removed.has(id)), ...added])];
}

const without = (ids: readonly string[], others: readonly string[]): string[] =>
	ids.filter((id) => !others.includes(id));

/** Les assignés ajoutés ou retirés dans le formulaire, reportés sur ceux d'aujourd'hui. */
function assigneeChanges(draft: Draft, checked: NewTask, current: readonly string[]) {
	const { original, openedAssignees = {}, keptAssigneeIds = [] } = draft;
	const before = [...Object.values(openedAssignees), ...keptAssigneeIds];
	const removed = new Set(
		without(original?.assigneeDiscordIds ?? [], draft.assigneeDiscordIds).flatMap(
			(discordId) => openedAssignees[discordId] ?? []
		)
	);
	const added = without(checked.assigneeIds, before);
	return removed.size + added.length > 0 && { assigneeIds: merged(current, removed, added) };
}

/** Un pôle mis à part n'est ni retiré ni ajouté : la personne ne l'a pas vu. */
function poleChanges(draft: Draft, checked: NewTask, current: readonly string[]) {
	const { original, keptPoleIds = [], openedKeptPoleIds = [] } = draft;
	const shown = original?.poleIds ?? [];
	const removed = new Set(without(shown, [...draft.poleIds, ...keptPoleIds]));
	const added = without(checked.poleIds, [...shown, ...openedKeptPoleIds]);
	return removed.size + added.length > 0 && { poleIds: merged(current, removed, added) };
}

/**
 * Ce qu'une modification vérifiée doit envoyer : seulement ce que la personne a changé
 * depuis l'ouverture. `checked` vient de `checkDraft` sur le même brouillon, `current`
 * est la tâche relue juste avant d'écrire : ce qu'un autre y a ajouté reste.
 */
export function editChanges(
	draft: Draft,
	checked: NewTask,
	current: Pick<Task, 'due' | 'assigneeIds' | 'poleIds'>
): TaskChanges {
	const { original } = draft;
	if (!original) {
		throw new DataError("brouillon sans valeurs d'origine");
	}
	const { title, due, priority } = checked;
	return {
		...(title !== original.title && { title }),
		...assigneeChanges(draft, checked, current.assigneeIds),
		// Comparés en jours : la même date écrite autrement ne change rien.
		...(due !== anyDay(original.dueText) && {
			due: due === undefined ? null : moveDue(current.due, due)
		}),
		...(draft.priority !== original.priority && { priority: priority ?? null }),
		...poleChanges(draft, checked, current.poleIds)
	};
}
