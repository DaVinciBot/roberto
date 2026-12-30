import type { Database as Published } from '@davincibot/database-types';

type Schema = Published['roberto'];
type Tables = Schema['Tables'];

/**
 * Table en ajout seul : `service_role` n'a pas le droit `UPDATE`, et la base fixe
 * `id` et `at`. Les types générés ignorent ces droits, d'où ce resserrement.
 */
interface AppendOnly<T extends Tables['alerts' | 'audit_log']> {
	Row: T['Row'];
	Insert: Omit<T['Insert'], 'at' | 'id'> & { at?: never; id?: never };
	Update: Record<string, never>;
	Relationships: T['Relationships'];
}

/*
 * Provisoire : `@davincibot/database-types` ne publie pas encore les tables des
 * tâches. Tout ce bloc disparaît dès que le paquet est à jour.
 */
interface Table<Row, Optional extends keyof Row = never> {
	Row: Row;
	Insert: Omit<Row, Optional> & Partial<Pick<Row, Optional>>;
	Update: Partial<Row>;
	Relationships: [];
}

interface SettingsColumns {
	enabled: boolean;
	hour: number;
	days_before: number[];
	overdue_weekdays: number[];
	destination: string;
	assignment_notice: boolean;
}

type Nullable<T> = { [Key in keyof T]: T[Key] | null };
type MemberRow = { discord_id: string; dm_failure_noticed: boolean } & Nullable<SettingsColumns>;
type BureauRow = { id: boolean } & { [Key in keyof SettingsColumns]: SettingsColumns[Key] };

// Un alias, pas une interface : supabase-js exige un type indexable.
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
type TaskTables = {
	notion_accounts: Table<
		{ discord_id: string; notion_id: string; left_on: string | null },
		'left_on'
	>;
	task_boards: Table<{ pole_id: string; channel_id: string; message_id: string }>;
	bureau_settings: Table<BureauRow, keyof BureauRow>;
	member_settings: Table<MemberRow, Exclude<keyof MemberRow, 'discord_id'>>;
	sent_reminders: Table<{ discord_id: string; day: string; destination: string; result: string }>;
	task_completions: Table<{ page_id: string; done_on: string }>;
};

/** Le seul schéma `roberto` : le bot ne peut pas nommer une table d'un autre service. */
export interface Database {
	roberto: Omit<Schema, 'Tables'> & {
		Tables: Omit<Tables, 'alerts' | 'audit_log'> &
			TaskTables & {
				alerts: AppendOnly<Tables['alerts']>;
				audit_log: AppendOnly<Tables['audit_log']>;
			};
	};
}
