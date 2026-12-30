/* Banc d'essai du cycle de vie : une application sur de fausses dépendances. */

import { vi } from 'vitest';
import { createApp } from '../../src/app.js';
import type { Alerter } from '../../src/core/alerter.js';
import { createI18n } from '../../src/core/i18n.js';
import type { JobDefinition, ModuleDefinition } from '../../src/discord/definitions.js';
import { createReporter } from '../../src/reporting.js';
import { captureLogger } from '../adapters/support.js';
import { BUREAU_ROLE_ID, fakeAppGuild, fakeClient, GUILD_ID } from './discord.js';

const CONFIG = {
	discord: {
		token: 'jeton-secret',
		guildId: GUILD_ID,
		bureauRoleId: BUREAU_ROLE_ID
	}
};

export const job = (name = 'purge', changes: Partial<JobDefinition> = {}): JobDefinition => ({
	name,
	everyMs: 1000,
	description: 'Purge',
	botPermissions: {},
	intents: {},
	run: vi.fn(() => Promise.resolve()),
	...changes
});

export const module = (
	name: string,
	changes: Partial<ModuleDefinition> = {}
): ModuleDefinition => ({
	name,
	locales: { fr: {} },
	commands: [],
	components: [],
	jobs: [],
	...changes
});

/** Les modules, ou de quoi les construire avec l'alerteur suivi, comme le fait `main.ts`. */
type Modules = ModuleDefinition[] | ((deps: { alerter: Alerter }) => ModuleDefinition[]);

export function setup(given: Modules = [], guild = fakeAppGuild()) {
	const discord = fakeClient(guild.guild);
	const calls: string[] = [];
	const note = (call: string) => {
		calls.push(call);
		return Promise.resolve();
	};
	const health = {
		listen: vi.fn(() => note('listen')),
		close: vi.fn(() => note('close'))
	};
	const alert = vi.fn<Alerter['alert']>(() => Promise.resolve());
	const exit = vi.fn<(code: number) => void>();
	const { logger, entries, output } = captureLogger();
	const reporter = createReporter({ alert }, logger);
	const modules = typeof given === 'function' ? given(reporter) : given;
	const app = createApp(CONFIG, {
		modules,
		i18n: createI18n({}),
		logger,
		reporter,
		client: discord.client,
		health,
		now: () => new Date(),
		exit
	});
	const sources = () => alert.mock.calls.map(([input]) => input.source);
	return {
		app,
		discord,
		guild,
		health,
		alert,
		reporter,
		logger,
		exit,
		entries,
		output,
		sources,
		calls,
		note
	};
}

/** Laisse passer les promesses en attente sans avancer l'horloge. */
export const settle = () => vi.advanceTimersByTimeAsync(0);

export const never = () => new Promise<never>(() => undefined);
