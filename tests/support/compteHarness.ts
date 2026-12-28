/* Le module des tâches sur des doubles en mémoire, atteint par le vrai routeur. */

import type { AuditEntry } from '../../src/core/audit.js';
import { createI18n } from '../../src/core/i18n.js';
import { createRouter } from '../../src/discord/router.js';
import { createTasksModule } from '../../src/modules/tasks/index.js';
import { captureLogger } from '../adapters/support.js';
import { BUREAU_ROLE_ID, fakeGuild, fakeInteraction, GUILD_ID } from './discord.js';
import { createMemoryRepository } from './memoryRepository.js';
import { createMemoryStore } from './memoryStore.js';
import { config, moduleDeps } from './modules.js';

export const ACTOR = '4000';
export const OTHER = '4001';

export const MEMBERS = [
	{ id: 'notion-ada', name: 'Ada' },
	{ id: 'notion-emile', name: 'Émile Zoé' }
];

export interface Target {
	readonly id?: string;
	readonly bot?: boolean;
	/** `null` : la personne n'est plus sur le serveur. */
	readonly roleIds?: readonly string[] | null;
	/** Membre tel que discord.js le garde en cache, et non tel que l'API l'envoie. */
	readonly cached?: boolean;
}

/** Comme discord.js, qui lève sur une option que la commande ne déclare pas. */
function declared<T>(expected: string, value: () => T): (name: string) => T {
	return (name) => {
		if (name !== expected) {
			throw new TypeError(`option inconnue : ${name}`);
		}
		return value();
	};
}

function fakeResolvedMember(roleIds: readonly string[], cached: boolean) {
	return { roles: cached ? { cache: new Map(roleIds.map((id) => [id, { id }])) } : roleIds };
}

/** Les options telles que discord.js les lit. */
function fakeOptions(subcommand: string, target: Target, notion: string) {
	const { id = ACTOR, bot = false, roleIds = [BUREAU_ROLE_ID], cached = false } = target;
	return {
		getSubcommand: () => subcommand,
		getUser: declared('membre', () => ({ id, bot })),
		getMember: declared('membre', () =>
			roleIds === null ? null : fakeResolvedMember(roleIds, cached)
		),
		getString: declared('notion', () => notion),
		getFocused: () => notion
	};
}

export async function createCompteHarness(members = MEMBERS) {
	if (!config.tasks) {
		throw new Error('configuration inerte sans tâches');
	}
	const entries: AuditEntry[] = [];
	const store = createMemoryStore(() => new Date());
	store.directory.members.push(...members);
	const repository = createMemoryRepository();
	const module = createTasksModule(config.tasks, {
		...moduleDeps,
		t: (key) => key,
		audit: { record: (entry) => Promise.resolve(void entries.push(entry)) },
		repository,
		store,
		bureauRoleId: BUREAU_ROLE_ID
	});
	const i18n = createI18n({ tasks: module.locales });
	const { logger, output } = captureLogger();
	const route = createRouter(
		{ guildId: GUILD_ID, roles: { bureau: BUREAU_ROLE_ID } },
		{
			modules: [module],
			i18n,
			logger,
			alerter: { alert: () => Promise.resolve() },
			isAvailable: () => true
		}
	);
	await module.start?.(fakeGuild());

	/** Lance `/compte` avec la seule permission déclarée : aucune. */
	async function run(subcommand: string, target: Target = {}, notion = 'notion-ada') {
		const fake = fakeInteraction({
			commandName: 'compte',
			userId: ACTOR,
			appPermissions: [],
			options: fakeOptions(subcommand, target, notion)
		});
		await route(fake.interaction);
		return fake;
	}

	async function suggest(typed: string) {
		const fake = fakeInteraction({
			kind: 'autocomplete',
			commandName: 'compte',
			options: fakeOptions('associer', {}, typed)
		});
		await route(fake.interaction);
		return fake.respond.mock.calls[0]?.[0] as { name: string; value: string }[];
	}

	return { module, i18n, store, repository, entries, output, run, suggest };
}
