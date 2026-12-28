import { MessageFlags, type ButtonInteraction, type ChatInputCommandInteraction } from 'discord.js';
import { expect, vi } from 'vitest';
import type { Alerter } from '../../src/core/alerter.js';
import { createI18n } from '../../src/core/i18n.js';
import { createLogger } from '../../src/core/logger.js';
import type { InteractionContext, ModuleDefinition } from '../../src/discord/definitions.js';
import { createRouter } from '../../src/discord/router.js';
import {
	BUREAU_ROLE_ID,
	fakeInteraction,
	GUILD_ID,
	type FakeInteractionOptions
} from '../support/discord.js';
import { command, component, moduleOf } from './fixtures.js';

export const i18n = createI18n({});

/** Un module avec une définition de chaque sorte, dont les fonctions sont espionnées. */
export function spiedModule() {
	const spies = {
		slash: vi.fn(() => Promise.resolve()),
		message: vi.fn(() => Promise.resolve()),
		autocomplete: vi.fn(() => Promise.resolve()),
		button: vi.fn(() => Promise.resolve()),
		menu: vi.fn(() => Promise.resolve()),
		modal: vi.fn(() => Promise.resolve())
	};
	const module = moduleOf({
		commands: [
			{ ...command, kind: 'slash', execute: spies.slash, autocomplete: spies.autocomplete },
			{ ...command, kind: 'message', name: 'Épingler', execute: spies.message }
		],
		components: [
			{ ...component, kind: 'button', execute: spies.button },
			{ ...component, kind: 'menu', action: 'pick', execute: spies.menu },
			{ ...component, kind: 'modal', action: 'form', execute: spies.modal }
		]
	});
	return { module, spies };
}

export function routerFor(...modules: ModuleDefinition[]) {
	return routerWith(() => true, ...modules);
}

export function routerWith(
	isAvailable: (module: string) => boolean,
	...modules: ModuleDefinition[]
) {
	const lines: string[] = [];
	const logger = createLogger('debug', { write: (line: string) => void lines.push(line) });
	const alert = vi.fn<Alerter['alert']>(() => Promise.resolve());
	const route = createRouter(
		{ guildId: GUILD_ID, roles: { bureau: BUREAU_ROLE_ID } },
		{ modules, i18n, logger, alerter: { alert }, isAvailable }
	);
	return { route, alert, logOutput: () => lines.join('') };
}

export const clear: FakeInteractionOptions = { commandName: 'clear' };

export function privately(content: string) {
	return { content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } };
}

export const notAllowed = privately(i18n.public('core:error.notAllowed'));

/** Un module dont la commande `clear` fait ce qu'on lui demande. */
export function moduleWhose(
	execute: (interaction: ChatInputCommandInteraction, ctx: InteractionContext) => Promise<void>,
	extra: object = {}
): ModuleDefinition {
	return moduleOf({ commands: [{ ...command, kind: 'slash', execute, ...extra }] });
}

export function referenceIn(alert: ReturnType<typeof routerFor>['alert']): string {
	const reference = alert.mock.calls[0]?.[0].reference ?? '';
	expect(reference).toMatch(/^[0-9a-f]{8}$/);
	return reference;
}

export async function run(options: FakeInteractionOptions) {
	const { module, spies } = spiedModule();
	const router = routerFor(module);
	const fake = fakeInteraction(options);
	await router.route(fake.interaction);
	return { ...router, fake, spies };
}

export function called(spies: ReturnType<typeof spiedModule>['spies']): string[] {
	return Object.entries(spies)
		.filter(([, spy]) => spy.mock.calls.length > 0)
		.map(([name]) => name);
}

/** Un module dont le bouton `menage:confirm` fait ce qu'on lui demande. */
export function moduleWhoseButton(
	execute: (interaction: ButtonInteraction) => Promise<void>
): ModuleDefinition {
	return moduleOf({
		components: [{ ...component, kind: 'button', execute: (interaction) => execute(interaction) }]
	});
}
