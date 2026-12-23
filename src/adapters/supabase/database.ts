/*
 * Types provisoires des tables du schéma `roberto`, à la forme de `supabase gen
 * types`. Ils seront remplacés par ceux de `@davincibot/database-types`.
 */

// Formes reprises de `supabase gen types` : des alias, qu'une interface ne remplace pas.
/* eslint-disable @typescript-eslint/consistent-type-definitions, @typescript-eslint/no-generated-empty-object-type */

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

type Empty = Record<never, never>;

export type Database = {
	roberto: {
		Tables: {
			alerts: {
				Row: {
					at: string;
					error_name: string;
					id: number;
					reference: string;
					source: string;
				};
				Insert: {
					at?: string;
					error_name: string;
					id?: never;
					reference: string;
					source: string;
				};
				// Table en ajout seul : `service_role` n'a pas le droit `UPDATE`.
				Update: Empty;
				Relationships: [];
			};
			audit_log: {
				Row: {
					action: string;
					actor_id: string;
					at: string;
					details: Json | null;
					id: number;
					result: string;
					target: string | null;
				};
				Insert: {
					action: string;
					actor_id: string;
					at?: string;
					details?: Json | null;
					id?: never;
					result: string;
					target?: string | null;
				};
				Update: Empty;
				Relationships: [];
			};
		};
		Views: Empty;
		Functions: Empty;
		Enums: Empty;
		CompositeTypes: Empty;
	};
};
