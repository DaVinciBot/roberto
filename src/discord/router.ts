/*
 * Passage obligé de toute interaction. Contrôles, dans l'ordre : serveur,
 * existence, droits du membre, module démarré, permissions du bot, puis
 * exécution. Un contrôle qui échoue arrête tout.
 */

import type { AutocompleteInteraction, Interaction, RepliableInteraction } from 'discord.js';
import type { Alerter } from '../core/alerter.js';
import { TransientError } from '../core/errors.js';
import type { I18n, Translate } from '../core/i18n.js';
import type { Logger } from '../core/logger.js';
import { PERMISSIONS, type AccessRule, type PermissionReasons } from '../core/permissions.js';
import { isAllowed, memberRoleIds } from './access.js';
import {
	isPermissionName,
	PERMISSION_BITS,
	type InteractionContext,
	type ModuleDefinition
} from './definitions.js';
import { createRegistry, type Registry } from './registry.js';
import { replyPrivately, reportFailure } from './replies.js';
import { findTarget, type Target } from './targets.js';

interface RouterConfig {
	guildId: string;
	roles: { bureau: string };
}

interface RouterDeps {
	modules: readonly ModuleDefinition[];
	i18n: I18n;
	logger: Logger;
	alerter: Alerter;
	/** Faux tant que le module n'a pas démarré, et pour de bon s'il a échoué. */
	isAvailable: (module: string) => boolean;
}

interface Router extends RouterDeps {
	config: RouterConfig;
	registry: Registry;
}

function allowed(router: Router, interaction: Interaction, rule: AccessRule): boolean {
	return isAllowed(memberRoleIds(interaction.member), rule, router.config.roles);
}

function contextFor(
	router: Router,
	interaction: Interaction,
	ids: Target['ids']
): InteractionContext {
	return {
		logger: router.logger.child({
			...ids,
			userId: interaction.user.id,
			interactionId: interaction.id
		}),
		t: router.i18n.forLocale(interaction.locale)
	};
}

function missingPermissions(interaction: Interaction, needed: PermissionReasons) {
	return Object.keys(PERMISSIONS)
		.filter(isPermissionName)
		.filter(
			(name) =>
				Object.hasOwn(needed, name) && !interaction.appPermissions.has(PERMISSION_BITS[name])
		);
}

/** Pourquoi l'interaction est refusée, ou rien si elle peut s'exécuter. */
function refusal(
	router: Router,
	interaction: Interaction,
	target: Target,
	t: Translate
): string | undefined {
	if (!allowed(router, interaction, target.access)) {
		return t('core:error.notAllowed');
	}
	if (!router.isAvailable(target.module)) {
		return t('core:error.unavailable');
	}
	const missing = missingPermissions(interaction, target.botPermissions);
	if (missing.length === 0) {
		return undefined;
	}
	const permission = missing
		.map((name) => t('core:error.quotedPermission', { permission: t(`core:permission.${name}`) }))
		.join(', ');
	return t('core:error.missingPermission', { permission });
}

async function act(router: Router, interaction: RepliableInteraction): Promise<void> {
	let source = 'router';
	try {
		const t = router.i18n.forLocale(interaction.locale);
		const target = findTarget(router.registry, interaction);
		if (!target) {
			await replyPrivately(interaction, t('core:error.expiredComponent'));
			return;
		}
		source = target.source;
		const refused = refusal(router, interaction, target, t);
		if (refused !== undefined) {
			await replyPrivately(interaction, refused);
			return;
		}
		await target.run(contextFor(router, interaction, target.ids));
	} catch (error) {
		await reportFailure(router, { source, error }, (reference) => {
			const t = router.i18n.forLocale(interaction.locale);
			const text =
				error instanceof TransientError
					? t('core:error.unavailable')
					: t('core:error.unexpected', { reference });
			return replyPrivately(interaction, text);
		});
	}
}

/** Saisie semi-automatique : tout refus ou échec ne propose rien. */
async function suggest(router: Router, interaction: AutocompleteInteraction): Promise<void> {
	let source = 'router';
	try {
		const entry = router.registry.slash.get(interaction.commandName);
		if (
			entry?.definition.autocomplete &&
			allowed(router, interaction, entry.definition.access) &&
			router.isAvailable(entry.module)
		) {
			const { name } = entry.definition;
			source = `${entry.module}/${name}`;
			const ctx = contextFor(router, interaction, { command: name });
			await entry.definition.autocomplete(interaction, ctx);
			return;
		}
		await interaction.respond([]);
	} catch (error) {
		await reportFailure(router, { source, error }, () =>
			interaction.responded ? Promise.resolve() : interaction.respond([])
		);
	}
}

/**
 * La fonction rendue ne rejette jamais. Elle ne répond rien à ce qui vient d'un
 * autre serveur ou d'un message privé.
 *
 * @throws {ConfigError} à la création, si les définitions se contredisent.
 */
export function createRouter(
	config: RouterConfig,
	deps: RouterDeps
): (interaction: Interaction) => Promise<void> {
	const router: Router = { ...deps, config, registry: createRegistry(deps.modules) };
	return async (interaction) => {
		if (interaction.guildId !== config.guildId) {
			return;
		}
		if (interaction.isAutocomplete()) {
			await suggest(router, interaction);
		} else {
			await act(router, interaction);
		}
	};
}
