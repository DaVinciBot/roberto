/* Le module des tâches : elles vivent dans Notion. */

import type { TasksConfig } from '../../core/config.js';
import { DataError } from '../../core/errors.js';
import type { ModuleDefinition, ModuleDeps } from '../../discord/definitions.js';
import { createAccounts } from './accounts.js';
import { createBoards } from './boards.js';
import { createTaskCache } from './cache.js';
import { createCompteCommand } from './commands/compte.js';
import { createFromMessageCommand } from './commands/creerDepuisMessage.js';
import { createRappelsCommand } from './commands/rappels.js';
import { createTableauCommand } from './commands/tableau.js';
import { createTacheCommand } from './commands/tache.js';
import { createTachesCommand } from './commands/taches.js';
import type { ConsultationDeps } from './consultation.js';
import type { CreationDeps } from './creation.js';
import { createDrafts } from './drafts.js';
import { createCancelButton } from './interactions/buttons/cancel.js';
import { createCardButton } from './interactions/buttons/card.js';
import { createModifyButton } from './interactions/buttons/edit.js';
import { createMineButton } from './interactions/buttons/mine.js';
import { createNewButton } from './interactions/buttons/new.js';
import { createOpenButton } from './interactions/buttons/open.js';
import { createPageButton } from './interactions/buttons/page.js';
import { createRetryButton } from './interactions/buttons/retry.js';
import { createStatusButton } from './interactions/buttons/status.js';
import { createPickMenu } from './interactions/menus/pick.js';
import { createPoleMenu } from './interactions/menus/pole.js';
import { createStatusMenu } from './interactions/menus/status.js';
import { createCreateModal } from './interactions/modals/create.js';
import { createEditModal } from './interactions/modals/edit.js';
import { createBoardsJob } from './jobs/boards.js';
import { createCleanup } from './jobs/cleanup.js';
import { createReminders } from './jobs/reminders.js';
import { createSyncJob } from './jobs/sync.js';
import fr from './locales/fr.json' with { type: 'json' };
import type { TasksRepository } from './repository.js';
import { createTaskService } from './service.js';
import type { TaskStore } from './store.js';
import { createActionWatch, createWatch } from './watch.js';

declare module '../../core/i18n.js' {
	interface LocaleResources {
		tasks: typeof fr;
	}
}

/** La longueur que montre une valeur d'alerte : au-delà, elle est coupée. */
const CODE_LIMIT = 200;

/** Autant de noms entiers que l'alerte peut en montrer, puis le nombre des autres. */
function listed(names: readonly string[]): string {
	const full = names.join(', ');
	if (full.length <= CODE_LIMIT) {
		return full;
	}
	for (let kept = names.length - 1; kept > 0; kept -= 1) {
		const others = names.length - kept;
		const rest = `${String(others)} ${others === 1 ? 'autre' : 'autres'}`;
		const text = `${names.slice(0, kept).join(', ')} et ${rest}, voir le journal`;
		if (text.length <= CODE_LIMIT) {
			return text;
		}
	}
	return `${String(names.length)} ${names.length === 1 ? 'nom' : 'noms'}, voir le journal`;
}

export type TasksDeps = ModuleDeps & {
	readonly repository: TasksRepository;
	readonly store: TaskStore;
	readonly bureauRoleId: string;
};

/** Le cache et les comptes, et les tableaux qui les suivent. */
function createServices(config: TasksConfig, deps: TasksDeps) {
	const { repository } = deps;
	const accounts = createAccounts({
		...deps,
		repository: repository.accounts,
		// Noms et mentions des tableaux changent ; la réponse ne les attend pas.
		changed: () => void boards.refreshAll()
	});
	const cache = createTaskCache({ ...deps, completions: repository.completions });
	const boards = createBoards({
		...deps,
		repository: repository.boards,
		cache,
		accounts,
		allowedCategoryIds: config.boardCategoryIds
	});
	cache.onChange((poleIds) => void boards.refresh(poleIds));
	cache.onStaleChange(() => void boards.refreshAll());
	const service = createTaskService({ ...deps, cache });
	const drafts = createDrafts(deps);
	return { accounts, cache, boards, service, drafts };
}

/** Ce qui crée des tâches : commandes, bouton, formulaire et menu. */
function createCreation(deps: CreationDeps) {
	return {
		commands: [createTacheCommand(deps), createFromMessageCommand(deps)],
		components: [
			createNewButton(deps),
			createRetryButton(deps),
			createCreateModal(deps),
			createPoleMenu(deps)
		]
	};
}

/** Ce qui montre et change des tâches. */
function createConsultation(deps: ConsultationDeps) {
	return {
		commands: [createTachesCommand(deps)],
		components: [
			createCardButton(deps),
			createMineButton(deps),
			createOpenButton(deps),
			createPageButton(deps),
			createModifyButton(deps),
			createStatusButton(deps),
			createCancelButton(deps),
			createPickMenu(deps),
			createStatusMenu(deps),
			createEditModal(deps)
		]
	};
}

/** Des identifiants de la configuration, le reste a déjà servi à `repository` et `store`. */
export function createTasksModule(config: TasksConfig, deps: TasksDeps): ModuleDefinition {
	const { store, logger, bureauRoleId } = deps;
	const services = createServices(config, deps);
	const { accounts, cache, boards } = services;
	const { alerter, now } = deps;
	const outages = {
		create: createActionWatch(deps, 'tasks/create'),
		status: createActionWatch(deps, 'tasks/status'),
		edit: createActionWatch(deps, 'tasks/edit'),
		description: createWatch(deps, 'tasks/fiche')
	};
	const shared = { ...services, alerter, logger, now, outages };
	const creation = createCreation(shared);
	const consultation = createConsultation({ ...shared, store });
	const allowedCategoryIds = config.boardCategoryIds;
	const reminders = createReminders({ ...deps, cache, accounts, boards });
	services.service.onAssigned(reminders.assigned);
	const { settings } = deps.repository;
	const sync = createSyncJob({ cache });
	const { lastFullLoadDay } = sync;
	const cleanup = createCleanup({ ...deps, ...services, lastFullLoadDay });

	return {
		name: 'tasks',
		locales: { fr },
		commands: [
			createCompteCommand({ accounts, cache, bureauRoleId }),
			createRappelsCommand({ settings, accounts, audit: deps.audit, changed: reminders.forget }),
			createTableauCommand({ boards, cache, allowedCategoryIds }),
			...creation.commands,
			...consultation.commands
		],
		components: [...creation.components, ...consultation.components],
		jobs: [sync.job, createBoardsJob({ boards, cache }), reminders.job, cleanup.job],
		async start(guild) {
			const missing = await store.checkSchema();
			if (missing.length > 0) {
				// L'alerte coupe un code long : le journal garde la liste entière.
				logger.error({ missing }, 'tâches : base Notion non conforme');
				// Des noms de champs, pas des données : l'alerte montre le code.
				throw new DataError('base Notion non conforme', listed(missing));
			}
			await accounts.load();
			await cache.load();
			await boards.start(guild);
			reminders.start(guild);
			cleanup.start(guild);
		},
		stop: async () => {
			await Promise.all([reminders.stop(), cleanup.stop(), boards.stop()]);
		}
	};
}
