/*
 * Droits des membres, recalculés à chaque interaction à partir du membre qu'elle
 * porte. Au moindre doute, c'est non.
 */

import type { CommandInteractionOptionResolver, Interaction } from 'discord.js';
import type { AccessRule } from '../core/permissions.js';

export function isAllowed(
	memberRoleIds: readonly string[],
	rule: AccessRule,
	roles: { bureau: string }
): boolean {
	return rule.anyOf.some((role) => memberRoleIds.includes(roles[role]));
}

/**
 * Rôles du membre, qu'il vienne du cache ou tel que l'API l'envoie. Aucun si on
 * ne sait pas les lire.
 */
export function memberRoleIds(
	member: Interaction['member'] | ReturnType<CommandInteractionOptionResolver['getMember']>
): readonly string[] {
	try {
		if (!member) {
			return [];
		}
		const { roles } = member;
		return Array.isArray(roles) ? roles : [...roles.cache.keys()];
	} catch {
		return [];
	}
}
