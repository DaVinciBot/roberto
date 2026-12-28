/*
 * Le bot entier, tel que `main.ts` l'assemble : application, routeur, planificateur, module
 * des tâches, adaptateur Notion, journal, audit et alertes. Seuls les bords sont simulés :
 * Discord, l'API de Notion, les requêtes vers Supabase et le webhook, et le dépôt. L'horloge
 * est celle des faux minuteurs de Vitest.
 */

import { Events, type ModalBuilder } from 'discord.js';
import { expect, vi } from 'vitest';
import { createAlerter } from '../../src/adapters/alerts.js';
import { createNotionStore } from '../../src/adapters/notion/store.js';
import { createAlertStore } from '../../src/adapters/supabase/alertStore.js';
import { createAuditLog } from '../../src/adapters/supabase/audit.js';
import { createSupabase } from '../../src/adapters/supabase/client.js';
import { createApp } from '../../src/app.js';
import { requiredPermissions } from '../../src/discord/definitions.js';
import { loadModules } from '../../src/modules.js';
import { PRIORITIES, STATUSES } from '../../src/modules/tasks/domain/task.js';
import { createTasksModule } from '../../src/modules/tasks/index.js';
import type { TasksRepository } from '../../src/modules/tasks/repository.js';
import { createReporter } from '../../src/reporting.js';
import { answering, captureLogger, recordingFetch, SUPABASE } from '../adapters/support.js';
import { CATEGORY_ID } from './boards.js';
import { idOf, last, shownModal, targetMessage } from './createHarness.js';
import { BUREAU_ROLE_ID, fakeClient, fakeInteraction, GUILD_ID } from './discord.js';
import { createFakeNotion, POLES_SOURCE, TASKS_SOURCE, TOKEN } from './fakeNotion.js';
import { createJourneyServer, type SlashInput } from './journeyDiscord.js';
import { createMemoryRepository } from './memoryRepository.js';
import { submitModal, type Answers } from './modalSubmit.js';

export const BOARD_CHANNEL = '9000';
/** Les noms sont des mots qu'on ne trouve nulle part ailleurs : voir `expectNoContent`. */
export const ADA = { discordId: '4001', notionId: 'notion-1', name: 'Ysolde' };
export const BOB = { discordId: '4002', notionId: 'notion-2', name: 'Perceval' };
export const CYD = { discordId: '4003', notionId: 'notion-3', name: 'Gauvain' };
export const PEOPLE = [ADA, BOB, CYD];
export const POLE_NAME = 'Zinzolin';

const TASKS_CONFIG = {
	notionToken: TOKEN,
	tasksSourceId: TASKS_SOURCE,
	polesSourceId: POLES_SOURCE,
	boardCategoryIds: [CATEGORY_ID]
};

/** Laisse finir ce qui est en cours, sans avancer l'horloge. */
export async function settle(): Promise<void> {
	for (let turn = 0; turn < 20; turn += 1) {
		await vi.advanceTimersByTimeAsync(0);
	}
}

/** Note chaque appel au dépôt, avec ce qu'il a reçu. */
function recorded(repository: TasksRepository, calls: unknown[]): TasksRepository {
	const wrap = (part: string, methods: object): object =>
		Object.fromEntries(
			Object.entries(methods).map(([name, method]) => [
				name,
				(...args: unknown[]) => {
					calls.push([`${part}.${name}`, ...args]);
					return (method as (...given: unknown[]) => unknown)(...args);
				}
			])
		);
	const parts = Object.entries(repository).map(([part, methods]) => [
		part,
		wrap(part, methods as object)
	]);
	return Object.fromEntries(parts) as TasksRepository;
}

/** Ce qui survit à un redémarrage : Notion, le serveur Discord, la base et les journaux. */
function createOutside() {
	const notion = createFakeNotion();
	// Comme Notion : la date de modification est arrondie à la minute.
	notion.state.now = () => new Date(Math.floor(Date.now() / 60_000) * 60_000);
	notion.state.users = PEOPLE.map(({ notionId, name }) => ({
		id: notionId,
		type: 'person' as const,
		name
	}));
	const pole = notion.addPole(POLE_NAME);
	const server = createJourneyServer(PEOPLE.map(({ discordId }) => discordId));
	const board = server.add(BOARD_CHANNEL);
	const calls: unknown[] = [];
	const repository = recorded(createMemoryRepository(), calls);
	const database = recordingFetch();
	vi.stubGlobal('fetch', database.fetch);
	const webhook = recordingFetch(answering(204));
	const logs = captureLogger();
	return { notion, pole, server, board, calls, repository, database, webhook, logs };
}

type Outside = ReturnType<typeof createOutside>;

/** Comme `main.ts` puis `wiring.ts`, avec le dépôt en mémoire. */
async function boot({ notion, server, repository, webhook, logs }: Outside) {
	const { logger } = logs;
	const now = () => new Date();
	const supabase = createSupabase(SUPABASE);
	const store = createAlertStore(supabase);
	const reporter = createReporter(
		createAlerter('https://webhook.example.test/secret', {
			store,
			logger,
			fetch: webhook.fetch,
			now
		}),
		logger
	);
	const audit = createAuditLog(supabase, { alerter: reporter.alerter, logger });
	const { modules, i18n } = loadModules(
		(deps) => [
			createTasksModule(TASKS_CONFIG, {
				...deps,
				bureauRoleId: BUREAU_ROLE_ID,
				repository,
				store: createNotionStore(TASKS_CONFIG, {
					alerter: deps.alerter,
					logger: deps.logger,
					fetch: notion.fetch,
					sleep: () => Promise.resolve(),
					statuses: STATUSES,
					priorities: PRIORITIES
				})
			})
		],
		{ alerter: reporter.alerter, audit, now, logger }
	);
	server.grant([...requiredPermissions(modules).keys()]);
	const discord = fakeClient(server.guild);
	const exit = vi.fn<(code: number) => void>();
	const app = createApp(
		{ discord: { token: 'jeton-secret', guildId: GUILD_ID, bureauRoleId: BUREAU_ROLE_ID } },
		{
			modules,
			i18n,
			logger,
			reporter,
			client: discord.client,
			health: { listen: () => Promise.resolve(), close: () => Promise.resolve() },
			now,
			exit
		}
	);
	const started = app.start();
	await settle();
	await started;
	return { app, discord, exit };
}

/** Les gestes des membres : chaque interaction passe par le client et le routeur. */
function createActions({ server }: Outside, events: () => NodeJS.EventEmitter) {
	async function send(userId: string, given: Parameters<typeof fakeInteraction>[0], extra = {}) {
		const fake = fakeInteraction({ ...given, userId, appPermissions: server.granted });
		Object.assign(fake.interaction, { channelId: BOARD_CHANNEL, ...extra });
		events().emit(Events.InteractionCreate, fake.interaction);
		await settle();
		return fake;
	}

	const slash = (userId: string, commandName: string, input: SlashInput = {}) =>
		send(userId, { commandName, options: server.slashOptions(commandName, input) });

	const click = (userId: string, customId: string) => send(userId, { kind: 'button', customId });

	const pick = (userId: string, customId: string, value: string) =>
		send(userId, { kind: 'menu', customId }, { values: [value] });

	const submit = (userId: string, modal: ModalBuilder, answers: Answers = {}) => {
		const { customId, fields } = submitModal(modal, answers);
		return send(userId, { kind: 'modal', customId }, { fields });
	};

	const onMessage = (userId: string, content: string) => {
		const target = targetMessage({ content });
		return send(
			userId,
			{ kind: 'message', commandName: 'Créer une tâche' },
			{ targetMessage: target, channelId: target.channelId }
		);
	};

	/** La fiche d'une tâche, par `/taches` puis son menu. */
	async function card(userId: string, taskId: string) {
		const list = await slash(userId, 'taches');
		return pick(userId, idOf(last(list), 'tasks:pick'), taskId);
	}

	return { slash, click, pick, submit, onMessage, card };
}

/** Ce que le bot a laissé derrière lui : messages, alertes, audit et pages Notion. */
function createTraces({ notion, server, board, calls, database, webhook, logs }: Outside) {
	const audit = () =>
		database.requests
			.filter(({ url }) => url.pathname.endsWith('/audit_log'))
			.map(({ body }) => body as { actor_id: string; action: string; result: string });
	const alerts = () => webhook.requests.map(({ body }) => (body as { content: string }).content);
	const boardText = () => JSON.stringify([...board.messages.values()].map(({ embed }) => embed));
	const inbox = (discordId: string) => server.dm(discordId).messages.map(({ text }) => text);

	/** Ni les journaux, ni l'audit, ni les alertes, ni la base ne reprennent ces contenus. */
	function expectNoContent(contents: readonly string[]): void {
		const written = [
			logs.output(),
			JSON.stringify(database.requests.map(({ body }) => body)),
			JSON.stringify(alerts()),
			JSON.stringify(calls)
		]
			.join('\n')
			.toLowerCase();
		// La recherche porte bien sur quelque chose.
		expect(logs.entries().length).toBeGreaterThan(0);
		expect(audit().length).toBeGreaterThan(0);
		expect(calls.length).toBeGreaterThan(0);
		const names = [...PEOPLE.map(({ name }) => name), POLE_NAME, 'titre confidentiel'];
		for (const content of [...contents, ...names]) {
			expect(written).not.toContain(content.toLowerCase());
		}
	}

	/** La tâche Notion de ce titre ; il n'y en a qu'une. */
	function page(title: string) {
		const found = [...notion.state.pages.values()].filter(({ values }) => values.Nom === title);
		expect(found).toHaveLength(1);
		return found[0] ?? expect.fail('page absente');
	}

	return { audit, alerts, boardText, inbox, expectNoContent, page };
}

/** `count` minutes du planificateur. */
async function minutes(count = 1): Promise<void> {
	for (let turn = 0; turn < count; turn += 1) {
		await vi.advanceTimersByTimeAsync(60_000);
		await settle();
	}
}

/** Saute à cet instant, puis laisse passer les tâches planifiées. */
async function jumpTo(instant: string, count = 1): Promise<void> {
	vi.setSystemTime(new Date(instant));
	await minutes(count);
}

export async function createWorld(at: string) {
	vi.setSystemTime(new Date(at));
	const outside = createOutside();
	let running = await boot(outside);
	const actions = createActions(outside, () => running.discord.events);
	const { notion, server, board, logs, pole } = outside;

	/** Les comptes, le tableau du pôle et les rappels, par les commandes du bureau. */
	async function setUp(): Promise<void> {
		for (const { discordId, notionId } of PEOPLE) {
			await actions.slash(ADA.discordId, 'compte', {
				sub: 'associer',
				options: { membre: discordId, notion: notionId }
			});
		}
		await actions.slash(ADA.discordId, 'tableau', {
			sub: 'installer',
			options: { pole: pole.id, salon: BOARD_CHANNEL }
		});
		await actions.slash(ADA.discordId, 'rappels', { sub: 'bureau', options: { actif: true } });
	}

	return {
		...actions,
		...createTraces(outside),
		notion,
		server,
		board,
		pole,
		minutes,
		jumpTo,
		setUp,
		logs,
		shownModal,
		get app() {
			return running.app;
		},
		get exit() {
			return running.exit;
		},
		/** Un nouveau processus sur le même Discord, le même Notion et la même base. */
		async restart(): Promise<void> {
			running = await boot(outside);
		}
	};
}
