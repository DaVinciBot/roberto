import { PERMISSION_BITS, requiredPermissions, type ModuleDefinition } from './definitions.js';

/** Valeur `permissions` du lien d'invitation : l'union de ce que déclarent les modules. */
export function permissionBits(modules: readonly ModuleDefinition[]): bigint {
	return [...requiredPermissions(modules).keys()].reduce(
		(bits, name) => bits | PERMISSION_BITS[name],
		0n
	);
}
