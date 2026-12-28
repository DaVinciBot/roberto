/*
 * Contrôle au démarrage. Les problèmes vont aux mainteneurs, par le journal et
 * les alertes : en français, et sans aucun nom tiré du serveur.
 */

import { PermissionFlagsBits, type Guild, type PermissionsBitField } from 'discord.js';
import { PERMISSION_BITS, requiredPermissions, type ModuleDefinition } from './definitions.js';

function permissionProblems(
	held: Readonly<PermissionsBitField>,
	modules: readonly ModuleDefinition[]
): string[] {
	const problems = held.has(PermissionFlagsBits.Administrator)
		? ['Le bot a la permission Administrator : la lui retirer.']
		: [];
	for (const [name, uses] of requiredPermissions(modules)) {
		// `false` : Administrator ne doit pas cacher ce qui manquera sans lui.
		if (!held.has(PERMISSION_BITS[name], false)) {
			const features = uses.map((use) => use.feature).join(', ');
			problems.push(`Permission ${name} manquante au bot. Fonctions touchées : ${features}.`);
		}
	}
	return problems;
}

/** Problèmes lisibles de la configuration du serveur ; vide si tout est en place. */
export function checkStartup(
	guild: Guild,
	modules: readonly ModuleDefinition[],
	bureauRoleId: string
): string[] {
	const role = guild.roles.cache.has(bureauRoleId)
		? []
		: [`Rôle bureau introuvable : aucun rôle du serveur n'a l'identifiant ${bureauRoleId}.`];
	const me = guild.members.me;
	if (me === null) {
		return [...role, 'Impossible de contrôler les permissions du bot : son membre est inconnu.'];
	}
	return [...role, ...permissionProblems(me.permissions, modules)];
}
