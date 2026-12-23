/*
 * Page `docs/permissions.md`, dérivée des déclarations. Des listes plutôt que des
 * tableaux : Prettier n'a rien à y réaligner.
 */

import { INTENTS, PERMISSIONS, type IntentName } from '../core/permissions.js';
import { intentUses, requiredPermissions, type ModuleDefinition, type Use } from './definitions.js';
import { permissionBits } from './invite.js';

/** Intents que le client demande, qu'une fonction les déclare ou non. */
const ALWAYS_REQUESTED: readonly IntentName[] = ['Guilds'];

/**
 * Rend un texte tel quel : ni Markdown ni HTML. Un retour à la ligne sortirait de
 * la liste.
 */
function literal(text: string): string {
	return text
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/[\\`*_[\]<>&~]/g, '\\$&');
}

function useLines(uses: readonly Use[]): string[] {
	return uses.map(({ feature, reason }) => `- ${literal(feature)} : ${literal(reason)}`);
}

function intentSection(modules: readonly ModuleDefinition[], name: IntentName): string[] {
	const uses = intentUses(modules, name);
	const requested = ALWAYS_REQUESTED.includes(name);
	if (!requested && uses.length === 0) {
		return [];
	}
	return [
		`### ${name}`,
		'',
		INTENTS[name],
		'',
		...(requested ? ['Il est toujours demandé par le client.', ''] : []),
		...(uses.length > 0 ? [...useLines(uses), ''] : [])
	];
}

function permissionSections(modules: readonly ModuleDefinition[]): string[] {
	const required = [...requiredPermissions(modules)];
	if (required.length === 0) {
		return ["Aucune permission n'est demandée.", ''];
	}
	return required.flatMap(([name, uses]) => [
		`### ${name}`,
		'',
		PERMISSIONS[name],
		'',
		...useLines(uses),
		''
	]);
}

export function renderPermissions(modules: readonly ModuleDefinition[]): string {
	const intents = Object.keys(INTENTS) as IntentName[];
	return [
		'Fichier généré par `pnpm docs:permissions` : ne pas modifier à la main.',
		'',
		'# Permissions Discord du bot',
		'',
		'## Intents',
		'',
		...intents.flatMap((name) => intentSection(modules, name)),
		'## Permissions',
		'',
		...permissionSections(modules),
		"## Lien d'invitation",
		'',
		`Il demande \`permissions=${permissionBits(modules).toString()}\`.`,
		''
	].join('\n');
}
