import { PERMISSION_BITS, requiredPermissions, type ModuleDefinition } from './definitions.js';

/** Lien d'invitation qui demande exactement les permissions déclarées. */
export function inviteUrl(applicationId: string, modules: readonly ModuleDefinition[]): string {
	const permissions = [...requiredPermissions(modules).keys()].reduce(
		(bits, name) => bits | PERMISSION_BITS[name],
		0n
	);
	const url = new URL('https://discord.com/oauth2/authorize');
	url.search = new URLSearchParams({
		client_id: applicationId,
		permissions: permissions.toString(),
		scope: 'bot applications.commands'
	}).toString();
	return url.toString();
}
