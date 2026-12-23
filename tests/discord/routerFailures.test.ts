import { MessageFlags } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { TransientError } from '../../src/core/errors.js';
import { fakeInteraction, type FakeInteractionOptions } from '../support/discord.js';
import {
	called,
	clear,
	i18n,
	moduleWhose,
	privately,
	referenceIn,
	routerFor,
	run,
	spiedModule
} from './routerHarness.js';

describe('erreurs', () => {
	const fail = (error: unknown) => () => {
		throw error;
	};

	it('répond, journalise et alerte avec la même référence', async () => {
		const error = new Error('secret');
		const router = routerFor(moduleWhose(fail(error)));
		const fake = fakeInteraction(clear);

		await router.route(fake.interaction);

		const reference = referenceIn(router.alert);
		expect(router.alert).toHaveBeenCalledWith({ source: 'menage/clear', error, reference });
		expect(fake.reply).toHaveBeenCalledExactlyOnceWith(
			privately(i18n.public('core:error.unexpected', { reference }))
		);
		expect(router.logOutput()).toContain(`"reference":"${reference}"`);
		expect(router.logOutput()).toContain('"source":"menage/clear"');
		expect(router.logOutput()).not.toContain('secret');
		expect(JSON.stringify(fake.reply.mock.calls)).not.toContain('secret');
	});

	it('dit qu’un service ne répond pas sur une panne passagère', async () => {
		const router = routerFor(moduleWhose(fail(new TransientError('secret'))));
		const fake = fakeInteraction(clear);

		await router.route(fake.interaction);

		expect(fake.reply).toHaveBeenCalledExactlyOnceWith(
			privately(i18n.public('core:error.unavailable'))
		);
		expect(router.alert).toHaveBeenCalledOnce();
	});

	it.each([
		['différée en privé', { flags: MessageFlags.Ephemeral }, 0],
		['différée en public, en retirant d’abord l’attente', {}, 1]
	] as const)('utilise followUp si la réponse a été %s', async (_case, defer, deletions) => {
		const router = routerFor(
			moduleWhose(async (interaction) => {
				await (interaction as { deferReply(o: object): Promise<void> }).deferReply(defer);
				throw new Error('secret');
			})
		);
		const fake = fakeInteraction(clear);

		await router.route(fake.interaction);

		const reference = referenceIn(router.alert);
		expect(fake.reply).not.toHaveBeenCalled();
		expect(fake.followUp).toHaveBeenCalledExactlyOnceWith(
			privately(i18n.public('core:error.unexpected', { reference }))
		);
		expect(fake.deleteReply).toHaveBeenCalledTimes(deletions);
	});

	it.each(['reply', 'deferUpdate'] as const)(
		'utilise followUp sans rien retirer après %s',
		async (method) => {
			const router = routerFor(
				moduleWhose(async (interaction) => {
					await (interaction as Record<typeof method, (m: string) => Promise<void>>)[method]('');
					throw new Error('secret');
				})
			);
			const fake = fakeInteraction(clear);

			await router.route(fake.interaction);

			expect(fake.followUp).toHaveBeenCalledOnce();
			expect(fake.deleteReply).not.toHaveBeenCalled();
		}
	);

	it.each([
		['rejette', () => Promise.reject(new Error('secret'))],
		['lève', fail(new Error('secret'))]
	])('ne rejette jamais quand l’alerte et la réponse échouent : %s', async (_case, broken) => {
		const router = routerFor(moduleWhose(fail(new Error('secret'))));
		const fake = fakeInteraction(clear);
		router.alert.mockImplementation(broken);
		fake.reply.mockImplementation(broken);

		await expect(router.route(fake.interaction)).resolves.toBeUndefined();

		expect(router.logOutput().match(/"level":"warn"/g)).toHaveLength(2);
		expect(router.logOutput()).not.toContain('secret');
	});

	it('ne rejette pas quand un refus ne peut pas partir', async () => {
		const router = routerFor(spiedModule().module);
		const fake = fakeInteraction({ ...clear, roleIds: [] });
		fake.reply.mockImplementation(() => Promise.reject(new Error('jeton expiré')));

		await expect(router.route(fake.interaction)).resolves.toBeUndefined();

		expect(router.alert).toHaveBeenCalledOnce();
	});
});

describe('saisie semi-automatique', () => {
	const typing: FakeInteractionOptions = { kind: 'autocomplete', commandName: 'clear' };

	it.each<[string, FakeInteractionOptions]>([
		['à un membre sans le rôle', { ...typing, roleIds: [] }],
		['à une commande inconnue', { ...typing, commandName: 'disparue' }],
		['à une commande de message', { ...typing, commandName: 'Épingler' }]
	])('ne propose rien %s', async (_case, options) => {
		const { spies, fake, alert } = await run(options);

		expect(called(spies)).toEqual([]);
		expect(fake.respond).toHaveBeenCalledExactlyOnceWith([]);
		expect(alert).not.toHaveBeenCalled();
	});

	it('ne propose rien sans fonction de saisie', async () => {
		const router = routerFor(moduleWhose(() => Promise.resolve()));
		const fake = fakeInteraction(typing);

		await router.route(fake.interaction);

		expect(fake.respond).toHaveBeenCalledExactlyOnceWith([]);
	});

	it('n’attend pas les permissions du bot', async () => {
		const { module, spies } = spiedModule();
		const needy = module.commands.map((c) => ({ ...c, botPermissions: { EmbedLinks: 'x' } }));
		const router = routerFor({ ...module, commands: needy });

		await router.route(fakeInteraction(typing).interaction);

		expect(spies.autocomplete).toHaveBeenCalledOnce();
	});

	it('ne propose rien, journalise et alerte quand la fonction échoue', async () => {
		const autocomplete = () => Promise.reject(new Error('secret'));
		const router = routerFor(moduleWhose(() => Promise.resolve(), { autocomplete }));
		const fake = fakeInteraction(typing);

		await router.route(fake.interaction);

		expect(fake.respond).toHaveBeenCalledExactlyOnceWith([]);
		expect(router.logOutput()).toContain(referenceIn(router.alert));
		expect(router.logOutput()).not.toContain('secret');
	});

	it('ne rejette pas quand la réponse vide échoue aussi', async () => {
		const router = routerFor(spiedModule().module);
		const fake = fakeInteraction({ ...typing, roleIds: [] });
		fake.respond.mockImplementation(() => Promise.reject(new Error('jeton expiré')));

		await expect(router.route(fake.interaction)).resolves.toBeUndefined();

		expect(router.alert).toHaveBeenCalledOnce();
	});
});
