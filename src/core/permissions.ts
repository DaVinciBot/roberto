/*
 * Catalogue des permissions et intents utilisés par le bot : ce que chacun
 * PERMET. Pourquoi une fonction en a besoin se déclare à côté d'elle.
 * `Administrator` n'y figure pas, et ne doit jamais y figurer.
 *
 * Ces textes français s'adressent aux mainteneurs et ne servent qu'à générer
 * `docs/permissions.md`. Les textes montrés par Discord viennent des locales.
 */

export const PERMISSIONS = {
	ViewChannel: "Voir un salon et lire ce qui s'y passe.",
	SendMessages: 'Écrire des messages dans un salon.',
	EmbedLinks: 'Afficher des encadrés et des aperçus de liens dans ses messages.'
} as const;

export const INTENTS = {
	Guilds: 'Connaître le serveur, ses salons et ses rôles, et suivre leurs changements.'
} as const;

export type PermissionName = keyof typeof PERMISSIONS;

export type IntentName = keyof typeof INTENTS;

/**
 * Pourquoi une fonction a besoin de chaque permission qu'elle demande. Les
 * raisons, en français, ne servent qu'à `docs/permissions.md`.
 */
export type PermissionReasons = Partial<Record<PermissionName, string>>;

/** Qui peut se servir d'une fonction : il suffit d'avoir l'un des rôles. */
export interface AccessRule {
	readonly anyOf: readonly 'bureau'[];
}
