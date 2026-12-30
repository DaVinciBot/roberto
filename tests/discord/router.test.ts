import { describe, expect, it, vi } from 'vitest';
import { ConfigError } from '../../src/core/errors.js';
import type { ModuleDefinition } from '../../src/discord/definitions.js';
import { fakeInteraction, type FakeInteractionOptions } from '../support/discord.js';
import { command, component, moduleOf } from './fixtures.js';
import {
	called,
	clear,
	i18n,
	moduleWhose,
	notAllowed,
	privately,
	routerFor,
	routerWith,
	run,
	spiedModule
} from './routerHarness.js';

const button: FakeInteractionOptions = { kind: 'button', customId: 'menage:confirm:42' };

const expired = privately(i18n.public('core:error.expiredComponent'));

describe('aiguillage', () => {
	it.each<[string, FakeInteractionOptions]>([
		['slash', clear],
		['message', { kind: 'message', commandName: 'Épingler' }],
		['autocomplete', { kind: 'autocomplete', commandName: 'clear' }],
		['button', button],
		['menu', { kind: 'menu', customId: 'menage:pick:' }],
		['modal', { kind: 'modal', customId: 'menage:form:a:b' }]
	])('confie une interaction %s à sa définition, et à elle seule', async (name, options) => {
		const { spies, fake } = await run(options);

		expect(called(spies)).toEqual([name]);
		expect(fake.reply).not.toHaveBeenCalled();
	});

	it.each([
		['menage:confirm:42', '42'],
		['menage:confirm:a:b:', 'a:b:'],
		['menage:confirm:', '']
	])("tire de %s l'argument « %s »", async (customId, argument) => {
		const { spies, fake } = await run({ kind: 'button', customId });

		expect(spies.button).toHaveBeenCalledWith(fake.interaction, argument, expect.anything());
	});

	it("traduit dans la langue de l'auteur et ne journalise que des identifiants", async () => {
		let text = '';
		const router = routerFor(
			moduleWhose((_fake, { logger, t }) => {
				text = t('core:error.notAllowed');
				logger.info('fait');
				return Promise.resolve();
			})
		);

		await router.route(fakeInteraction({ ...clear, locale: 'en-GB' }).interaction);

		expect(text).toBe(i18n.forLocale('en-GB')('core:error.notAllowed'));
		const line = JSON.parse(router.logOutput()) as Record<string, unknown>;
		expect(line).toMatchObject({ command: 'clear', userId: '4000', interactionId: '3000' });
	});

	it("ne journalise pas l'argument d'un composant", async () => {
		const router = routerFor(
			moduleOf({
				components: [
					{
						...component,
						kind: 'button',
						execute: (_fake, _argument, { logger }) => {
							logger.info('fait');
							return Promise.resolve();
						}
					}
				]
			})
		);
		const fake = fakeInteraction({ kind: 'button', customId: 'menage:confirm:confidentiel' });

		await router.route(fake.interaction);

		expect(router.logOutput()).toContain('"action":"confirm"');
		expect(router.logOutput()).not.toContain('confidentiel');
	});
});

describe('serveur', () => {
	it.each<[string, FakeInteractionOptions]>([
		['un autre serveur', { ...clear, guildId: '9999' }],
		['un message privé', { ...clear, guildId: null }],
		['un ancien bouton ailleurs', { kind: 'button', customId: 'x', guildId: '9999' }],
		['une saisie ailleurs', { kind: 'autocomplete', commandName: 'clear', guildId: '9999' }]
	])('ignore %s en silence', async (_case, options) => {
		const { spies, fake, alert, logOutput } = await run(options);

		expect(called(spies)).toEqual([]);
		expect(fake.reply).not.toHaveBeenCalled();
		expect(fake.followUp).not.toHaveBeenCalled();
		expect(fake.respond).not.toHaveBeenCalled();
		expect(alert).not.toHaveBeenCalled();
		expect(logOutput()).toBe('');
	});
});

describe('existence', () => {
	it.each<[string, FakeInteractionOptions]>([
		['un ancien bouton', { kind: 'button', customId: 'menage:disparu:1' }],
		['un module inconnu', { kind: 'button', customId: 'autre:confirm:1' }],
		['un identifiant sans argument', { kind: 'button', customId: 'menage:confirm' }],
		['un identifiant vide', { kind: 'button', customId: '' }],
		['un bouton pris pour un menu', { kind: 'menu', customId: 'menage:confirm:1' }],
		['un formulaire inconnu', { kind: 'modal', customId: '__proto__:constructor:' }],
		['une commande inconnue', { commandName: 'disparue' }],
		["une propriété d'objet", { commandName: 'toString' }],
		["une commande d'une autre sorte", { kind: 'message', commandName: 'clear' }],
		['une commande sur un membre', { kind: 'user', commandName: 'clear' }]
	])("répond que %s n'est plus valable", async (_case, options) => {
		const { spies, fake } = await run(options);

		expect(called(spies)).toEqual([]);
		expect(fake.reply).toHaveBeenCalledExactlyOnceWith(expired);
	});

	it('le dit même à un membre sans droits', async () => {
		const { fake } = await run({ commandName: 'disparue', roleIds: [] });

		expect(fake.reply).toHaveBeenCalledExactlyOnceWith(expired);
	});
});

describe('droits', () => {
	it.each<[string, FakeInteractionOptions]>([
		['sans le rôle', { ...clear, roleIds: ['1'] }],
		['sans membre', { ...clear, member: null }],
		['aux rôles illisibles', { ...clear, member: {} }]
	])('refuse un membre %s, même si Discord a laissé passer', async (_case, options) => {
		const { spies, fake } = await run(options);

		expect(called(spies)).toEqual([]);
		expect(fake.reply).toHaveBeenCalledExactlyOnceWith(notAllowed);
	});

	it("accepte un membre brut de l'API qui a le rôle", async () => {
		const { spies } = await run({ ...clear, member: { roles: ['2000'] } });

		expect(called(spies)).toEqual(['slash']);
	});

	it('revérifie les droits à chaque clic', async () => {
		const { module, spies } = spiedModule();
		const { route } = routerFor(module);
		const second = fakeInteraction({ ...button, roleIds: [] });

		await route(fakeInteraction(button).interaction);
		await route(second.interaction);

		expect(spies.button).toHaveBeenCalledOnce();
		expect(second.reply).toHaveBeenCalledExactlyOnceWith(notAllowed);
	});

	it('refuse quand la règle ne nomme aucun rôle', async () => {
		const execute = () => Promise.reject(new Error('jamais'));
		const router = routerFor(moduleWhose(execute, { access: { anyOf: [] } }));
		const fake = fakeInteraction(clear);

		await router.route(fake.interaction);

		expect(fake.reply).toHaveBeenCalledExactlyOnceWith(notAllowed);
		expect(router.alert).not.toHaveBeenCalled();
	});
});

describe('permissions du bot', () => {
	const botPermissions = { EmbedLinks: 'encadrés', SendMessages: 'messages' };
	const execute = () => Promise.resolve();

	async function missing(options: FakeInteractionOptions) {
		const router = routerFor(moduleWhose(execute, { botPermissions }));
		const fake = fakeInteraction({ ...clear, ...options });
		await router.route(fake.interaction);
		return fake.reply;
	}

	it('nomme la permission qui manque au bot', async () => {
		const reply = await missing({ appPermissions: ['EmbedLinks'] });
		const text = i18n.public('core:error.missingPermission', {
			permission: '« Envoyer des messages »'
		});

		expect(reply).toHaveBeenCalledExactlyOnceWith(privately(text));
		expect(text).toContain('« Envoyer des messages »');
		expect(text).not.toContain('la permission');
	});

	it('les nomme toutes quand il en manque plusieurs', async () => {
		const reply = await missing({ appPermissions: [] });
		const text = i18n.public('core:error.missingPermission', {
			permission: '« Envoyer des messages », « Intégrer des liens »'
		});

		expect(reply).toHaveBeenCalledExactlyOnceWith(privately(text));
	});

	it('laisse passer quand elles sont toutes là', async () => {
		const reply = await missing({ appPermissions: ['EmbedLinks', 'SendMessages'] });

		expect(reply).not.toHaveBeenCalled();
	});

	it('vérifie les droits du membre avant', async () => {
		const reply = await missing({ roleIds: [] });

		expect(reply).toHaveBeenCalledExactlyOnceWith(notAllowed);
	});
});

describe('au démarrage', () => {
	const execute = () => Promise.resolve();
	const slash = { ...command, kind: 'slash' as const, execute };
	const pinned = { ...command, kind: 'message' as const, execute };
	const pressed = { ...component, kind: 'button' as const, execute };
	const form = { ...component, kind: 'modal' as const, execute };

	it.each<[string, ModuleDefinition[]]>([
		['deux modules du même nom', [moduleOf({}), moduleOf({})]],
		['deux commandes du même nom', [moduleOf({ commands: [slash, slash] })]],
		[
			'une commande reprise par un autre module',
			[moduleOf({ commands: [slash] }), moduleOf({ name: 'autre', commands: [slash] })]
		],
		['deux boutons de la même action', [moduleOf({ components: [pressed, pressed] })]],
		['un module sans nom', [moduleOf({ name: ' ' })]],
		['un module dont le nom a « : »', [moduleOf({ name: 'a:b' })]],
		['une commande sans nom', [moduleOf({ commands: [{ ...slash, name: '' }] })]],
		['une action vide', [moduleOf({ components: [{ ...pressed, action: ' ' }] })]]
	])('refuse %s', (_case, modules) => {
		expect(() => routerFor(...modules)).toThrow(ConfigError);
	});

	it('accepte un même nom pour des sortes ou des modules différents', () => {
		const modules = [
			moduleOf({
				commands: [slash, pinned],
				components: [pressed, form]
			}),
			moduleOf({ name: 'autre', components: [pressed] })
		];

		expect(() => routerFor(...modules)).not.toThrow();
	});
});

describe('module indisponible', () => {
	const unavailable = privately(i18n.public('core:error.unavailable'));

	it.each<[string, FakeInteractionOptions]>([
		['slash', clear],
		['message', { kind: 'message', commandName: 'Épingler' }],
		['button', button],
		['menu', { kind: 'menu', customId: 'menage:pick:' }],
		['modal', { kind: 'modal', customId: 'menage:form:a' }]
	])('répond en privé à une interaction %s sans rien exécuter', async (_kind, options) => {
		const { module, spies } = spiedModule();
		const router = routerWith(() => false, module);
		const fake = fakeInteraction(options);

		await router.route(fake.interaction);

		expect(fake.reply).toHaveBeenCalledExactlyOnceWith(unavailable);
		expect(called(spies)).toEqual([]);
		expect(router.alert).not.toHaveBeenCalled();
	});

	it('ne propose rien à la saisie semi-automatique', async () => {
		const { module, spies } = spiedModule();
		const fake = fakeInteraction({ kind: 'autocomplete', commandName: 'clear' });

		await routerWith(() => false, module).route(fake.interaction);

		expect(fake.respond).toHaveBeenCalledExactlyOnceWith([]);
		expect(called(spies)).toEqual([]);
	});

	it("vérifie d'abord les droits du membre", async () => {
		const { module } = spiedModule();
		const fake = fakeInteraction({ ...clear, roleIds: [] });

		await routerWith(() => false, module).route(fake.interaction);

		expect(fake.reply).toHaveBeenCalledExactlyOnceWith(notAllowed);
	});

	it('interroge la disponibilité du module visé', async () => {
		const isAvailable = vi.fn(() => true);
		const { module } = spiedModule();

		await routerWith(isAvailable, module).route(fakeInteraction(button).interaction);

		expect(isAvailable).toHaveBeenCalledWith('menage');
	});
});
