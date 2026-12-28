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

/** Le seul schéma `roberto` : le bot ne peut pas nommer une table d'un autre service. */
export interface Database {
	roberto: Omit<Schema, 'Tables'> & {
		Tables: Omit<Tables, 'alerts' | 'audit_log'> & {
			alerts: AppendOnly<Tables['alerts']>;
			audit_log: AppendOnly<Tables['audit_log']>;
		};
	};
}
