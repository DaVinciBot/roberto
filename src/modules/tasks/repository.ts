import type { RobertoClient } from '../../adapters/supabase/client.js';
import { createAccounts, createBoards } from './data/accounts.js';
import { createCompletions, createReminders } from './data/history.js';
import { createDmFailures, createSettings } from './data/settings.js';
import type { BureauSettings, MemberSettings } from './domain/settings.js';
import type { Day } from './domain/task.js';

export interface Account {
	readonly discordId: string;
	readonly notionId: string;
}

export interface Board {
	readonly poleId: string;
	readonly channelId: string;
	readonly messageId: string;
}

export type ReminderResult = 'sent' | 'failed';

/** Ce que le module garde en base : des identifiants, des dates et des réglages, aucun contenu. */
export interface TasksRepository {
	accounts: {
		/** Les comptes associés, partis compris. */
		list(): Promise<Account[]>;
		/** N'écrase rien : un compte de chaque côté au plus. */
		link(account: Account): Promise<'linked' | 'alreadyLinked'>;
		/** Efface aussi les réglages personnels ; dit si un compte était associé. */
		unlink(discordId: string): Promise<boolean>;
		/** Garde la première date de départ notée ; `null` l'efface. */
		markLeft(discordId: string, day: Day | null): Promise<void>;
		/**
		 * Efface les partis avant `day`, leurs réglages et leurs rappels, sauf ceux de `spare` ;
		 * rend leur nombre.
		 */
		purgeLeftBefore(day: Day, spare?: readonly string[]): Promise<number>;
	};
	boards: {
		list(): Promise<Board[]>;
		save(board: Board): Promise<void>;
		remove(poleId: string): Promise<void>;
	};
	settings: {
		bureau(): Promise<BureauSettings>;
		saveBureau(settings: BureauSettings): Promise<void>;
		member(discordId: string): Promise<MemberSettings | undefined>;
		/** Remplace tous les réglages personnels ; `null` les vide. */
		saveMember(discordId: string, settings: MemberSettings | null): Promise<void>;
		/** Efface les réglages personnels restés sans compte associé ; rend leur nombre. */
		purgeOrphans(): Promise<number>;
	};
	reminders: {
		wasSent(discordId: string, day: Day, destination: string): Promise<boolean>;
		/** `destination` vaut `dm` ou `channel:<identifiant>`. */
		record(discordId: string, day: Day, destination: string, result: ReminderResult): Promise<void>;
		purgeBefore(day: Day): Promise<void>;
	};
	dmFailures: {
		/** Vrai une seule fois, jusqu'à `clear`. */
		claimNotice(discordId: string): Promise<boolean>;
		clear(discordId: string): Promise<void>;
	};
	completions: {
		/** Garde le premier jour où la tâche a été vue finie. */
		seen(taskId: string, day: Day): Promise<void>;
		forget(taskId: string): Promise<void>;
		dueBefore(day: Day): Promise<string[]>;
	};
}

export function createTasksRepository(client: RobertoClient): TasksRepository {
	return {
		accounts: createAccounts(client),
		boards: createBoards(client),
		settings: createSettings(client),
		reminders: createReminders(client),
		dmFailures: createDmFailures(client),
		completions: createCompletions(client)
	};
}
