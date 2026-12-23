import { PERMISSION_BITS, requiredPermissions, type ModuleDefinition } from './definitions.js';

/** Valeur `permissions` du lien d'invitation : l'union de ce que déclarent les modules. */
export function permissionBits(modules: readonly ModuleDefinition[]): bigint {
	return [...requiredPermissions(modules).keys()].reduce(
		(bits, name) => bits | PERMISSION_BITS[name],
		0n
	);
}

/** Lien d'invitation qui demande exactement les permissions déclarées. */
export function inviteUrl(applicationId: string, modules: readonly ModuleDefinition[]): string {
	const url = new URL('https://discord.com/oauth2/authorize');
	url.search = new URLSearchParams({
		client_id: applicationId,
		permissions: permissionBits(modules).toString(),
		scope: 'bot applications.commands'
	}).toString();
	return url.toString();
}
