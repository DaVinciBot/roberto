/*
 * Page `docs/permissions.md`, dérivée des déclarations. Des listes plutôt que des
 * tableaux : Prettier n'a rien à y réaligner.
 */

import { INTENTS, PERMISSIONS, type IntentName } from '../core/permissions.js';
import {
	ALWAYS_REQUESTED_INTENTS,
	intentUses,
	requiredPermissions,
	type ModuleDefinition,
	type Use
} from './definitions.js';
import { permissionBits } from './invite.js';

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
	const requested = ALWAYS_REQUESTED_INTENTS.includes(name);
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
		'En savoir plus : [Liste des intents et de leurs événements](https://docs.discord.com/developers/events/gateway#list-of-intents), [Guide des intents avec discord.js](https://discordjs.guide/legacy/popular-topics/intents).',
		'',
		...intents.flatMap((name) => intentSection(modules, name)),
		'## Permissions',
		'',
		"En savoir plus : [Liste et calcul des permissions](https://docs.discord.com/developers/topics/permissions), [Chaque réglage d'un salon, expliqué sans code](https://support.discord.com/hc/en-us/articles/10543994968087-Channel-Permissions-Settings-101).",
		'',
		...permissionSections(modules),
		"## Lien d'invitation",
		'',
		`Il demande \`permissions=${permissionBits(modules).toString()}\`.`,
		''
	].join('\n');
}
