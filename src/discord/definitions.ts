/*
 * Ce qu'un module déclare : commandes, composants et tâches planifiées, avec les
 * permissions de chacun. Le routage, la synchronisation des commandes,
 * l'invitation et la documentation en sont dérivés.
 */

import {
	GatewayIntentBits,
	PermissionFlagsBits,
	type AnySelectMenuInteraction,
	type AutocompleteInteraction,
	type ButtonInteraction,
	type ChatInputCommandInteraction,
	type Guild,
	type MessageContextMenuCommandInteraction,
	type ModalSubmitInteraction,
	type SlashCommandBuilder
} from 'discord.js';
import type { Alerter } from '../core/alerter.js';
import type { AuditLog } from '../core/audit.js';
import { ConfigError } from '../core/errors.js';
import type { Translate, TranslationKey } from '../core/i18n.js';
import type { Logger } from '../core/logger.js';
import {
	PERMISSIONS,
	type AccessRule,
	type IntentName,
	type PermissionName,
	type PermissionReasons
} from '../core/permissions.js';

// Ces annotations ne compilent plus si un nom du catalogue est inconnu de Discord.
export const PERMISSION_BITS: Readonly<Record<PermissionName, bigint>> = PermissionFlagsBits;
export const INTENT_BITS: Readonly<Record<IntentName, GatewayIntentBits>> = GatewayIntentBits;

export interface InteractionContext {
	readonly logger: Logger;
	/** Traduit dans la langue de l'auteur de l'interaction. */
	readonly t: Translate;
}

interface Declared {
	readonly botPermissions: PermissionReasons;
	/** Pourquoi la fonction a besoin de chaque intent. */
	readonly intents: Partial<Record<IntentName, string>>;
}

interface Described extends Declared {
	/**
	 * En français, pour les mainteneurs : ne sert qu'à `docs/permissions.md`.
	 * Le texte montré par Discord vient des locales.
	 */
	readonly description: string;
}

interface CommandBase extends Described {
	readonly name: string;
	/** Texte des locales montré par `/help` et, pour une commande slash, par Discord. */
	readonly descriptionKey: TranslationKey;
	readonly access: AccessRule;
}

export interface SlashCommandDefinition extends CommandBase {
	readonly kind: 'slash';
	/** Ajoute les options de la commande. */
	readonly build?: (builder: SlashCommandBuilder, t: Translate) => void;
	execute(interaction: ChatInputCommandInteraction, ctx: InteractionContext): Promise<void>;
	autocomplete?(interaction: AutocompleteInteraction, ctx: InteractionContext): Promise<void>;
}

export interface MessageCommandDefinition extends CommandBase {
	readonly kind: 'message';
	execute(
		interaction: MessageContextMenuCommandInteraction,
		ctx: InteractionContext
	): Promise<void>;
}

export type CommandDefinition = SlashCommandDefinition | MessageCommandDefinition;

interface ComponentBase extends Described {
	/** Sans `:`, qui sépare les parties de l'identifiant `<module>:<action>:<argument>`. */
	readonly action: string;
	readonly access: AccessRule;
}

export interface ButtonDefinition extends ComponentBase {
	readonly kind: 'button';
	execute(interaction: ButtonInteraction, argument: string, ctx: InteractionContext): Promise<void>;
}

export interface MenuDefinition extends ComponentBase {
	readonly kind: 'menu';
	execute(
		interaction: AnySelectMenuInteraction,
		argument: string,
		ctx: InteractionContext
	): Promise<void>;
}

export interface ModalDefinition extends ComponentBase {
	readonly kind: 'modal';
	execute(
		interaction: ModalSubmitInteraction,
		argument: string,
		ctx: InteractionContext
	): Promise<void>;
}

export type ComponentDefinition = ButtonDefinition | MenuDefinition | ModalDefinition;

export interface JobDefinition extends Described {
	readonly name: string;
	readonly everyMs: number;
	run(now: Date): Promise<void>;
}

/** Ce que `wiring.ts` peut donner à un module. */
export interface ModuleDeps {
	alerter: Alerter;
	audit: AuditLog;
	/** Pour les messages publics : en français. À appeler après la construction. */
	t: Translate;
	now: () => Date;
	logger: Logger;
}

export interface ModuleDefinition {
	/** Aussi l'espace de noms de ses textes. */
	readonly name: string;
	readonly locales: { readonly fr: object; readonly en?: object };
	readonly commands: readonly CommandDefinition[];
	readonly components: readonly ComponentDefinition[];
	readonly jobs: readonly JobDefinition[];
	/**
	 * Rappelé après une `TransientError`, jamais pendant un appel en cours : le refaire ne
	 * doit rien doubler. Toute autre erreur arrête le module jusqu'au redémarrage.
	 */
	start?(guild: Guild): Promise<void>;
	/**
	 * Appelé à l'arrêt : ne commence plus rien en fond, et finit quand ce qui était en
	 * cours l'est. L'arrêt force la sortie s'il dépasse son délai.
	 */
	stop?(): Promise<void>;
}

function validate(subject: string, definition: Described): void {
	if (definition.description.trim() === '') {
		throw new ConfigError(`${subject} : description vide`);
	}
	const reasons = { ...definition.botPermissions, ...definition.intents };
	for (const [name, reason] of Object.entries(reasons)) {
		if (reason.trim() === '') {
			throw new ConfigError(`${subject} : raison vide pour ${name}`);
		}
	}
}

/** @throws {ConfigError} si la description ou une raison est vide. */
export function defineCommand(definition: CommandDefinition): CommandDefinition {
	validate(definition.name, definition);
	return definition;
}

/** @throws {ConfigError} si la description ou une raison est vide, ou l'action contient `:`. */
export function defineComponent(definition: ComponentDefinition): ComponentDefinition {
	validate(definition.action, definition);
	if (definition.action.includes(':')) {
		throw new ConfigError(`${definition.action} : « : » est interdit dans une action`);
	}
	return definition;
}

/** @throws {ConfigError} si la description ou une raison est vide. */
export function defineJob(definition: JobDefinition): JobDefinition {
	validate(definition.name, definition);
	return definition;
}

function features(module: ModuleDefinition): { feature: string; declared: Declared }[] {
	const named = [
		...module.commands.map((command) => ({ name: command.name, declared: command })),
		...module.components.map((component) => ({ name: component.action, declared: component })),
		...module.jobs.map((job) => ({ name: job.name, declared: job }))
	];
	return named.map(({ name, declared }) => ({ feature: `${module.name} / ${name}`, declared }));
}

export function isPermissionName(name: string): name is PermissionName {
	return Object.hasOwn(PERMISSIONS, name);
}

export interface Use {
	/** `<module> / <fonction>`. */
	readonly feature: string;
	readonly reason: string;
}

/** Les fonctions qui donnent une raison, avec cette raison. */
function usesOf(
	modules: readonly ModuleDefinition[],
	reasonOf: (declared: Declared) => string | undefined
): Use[] {
	return modules.flatMap(features).flatMap(({ feature, declared }) => {
		const reason = reasonOf(declared);
		return reason === undefined ? [] : [{ feature, reason }];
	});
}

/**
 * Permissions que demandent les modules, dans l'ordre du catalogue, avec pour
 * chacune les fonctions qui en ont besoin et pourquoi.
 */
export function requiredPermissions(
	modules: readonly ModuleDefinition[]
): Map<PermissionName, Use[]> {
	const required = new Map<PermissionName, Use[]>();
	for (const name of Object.keys(PERMISSIONS).filter(isPermissionName)) {
		const uses = usesOf(modules, (declared) => declared.botPermissions[name]);
		if (uses.length > 0) {
			required.set(name, uses);
		}
	}
	return required;
}

/** Fonctions qui ont besoin de cet intent, et pourquoi. */
export function intentUses(modules: readonly ModuleDefinition[], name: IntentName): Use[] {
	return usesOf(modules, (declared) => declared.intents[name]);
}

/** Intents que le client demande, qu'une fonction les déclare ou non. */
export const ALWAYS_REQUESTED_INTENTS: readonly IntentName[] = ['Guilds'];

/** Intents à demander à Discord : les précédents et ceux des modules, sans doublon. */
export function requiredIntents(modules: readonly ModuleDefinition[]): IntentName[] {
	const declared = modules
		.flatMap(features)
		.flatMap(({ declared }) => Object.keys(declared.intents) as IntentName[]);
	return [...new Set([...ALWAYS_REQUESTED_INTENTS, ...declared])];
}
