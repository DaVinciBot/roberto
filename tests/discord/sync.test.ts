import { ApplicationCommandOptionType, ApplicationCommandType } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { createI18n, type I18n } from '../../src/core/i18n.js';
import type { ModuleDefinition, SlashCommandDefinition } from '../../src/discord/definitions.js';
import { syncCommands } from '../../src/discord/sync.js';
import { asRegistered, fakeCommandGuild } from '../support/discord.js';
import { command, moduleOf } from './fixtures.js';

const i18n = createI18n({});
const description = i18n.public('core:error.unavailable');

const slash: SlashCommandDefinition = {
	...command,
	build: (builder) => {
		builder
			.addStringOption((option) => option.setName('motif').setDescription('Pourquoi'))
			.addIntegerOption((option) =>
				option
					.setName('nombre')
					.setDescription('Combien')
					.setRequired(true)
					.setMinValue(1)
					.addChoices({ name: 'un', value: 1 }, { name: 'dix', value: 10 })
			)
			.addChannelOption((option) => option.setName('salon').setDescription('Où'));
	}
};

const modules: ModuleDefinition[] = [
	moduleOf({
		commands: [
			slash,
			{ ...command, kind: 'message', name: 'Créer une tâche', execute: () => Promise.resolve() }
		]
	})
];

/** Ce que Discord renvoie pour ces commandes : champs par défaut ajoutés, `false` omis. */
const registeredSlash = {
	type: ApplicationCommandType.ChatInput,
	name: 'clear',
	name_localizations: null,
	description,
	description_localizations: null,
	default_member_permissions: '0',
	dm_permission: true,
	contexts: null,
	integration_types: [0],
	nsfw: false,
	options: [
		{ type: ApplicationCommandOptionType.String, name: 'motif', description: 'Pourquoi' },
		{
			type: ApplicationCommandOptionType.Integer,
			name: 'nombre',
			description: 'Combien',
			required: true,
			min_value: 1,
			choices: [
				{ name: 'un', value: 1 },
				{ name: 'dix', value: 10 }
			]
		},
		{ type: ApplicationCommandOptionType.Channel, name: 'salon', description: 'Où' }
	]
};
const registeredMessage = {
	type: ApplicationCommandType.Message,
	name: 'Créer une tâche',
	name_localizations: null,
	description: '',
	description_localizations: null,
	default_member_permissions: '0',
	nsfw: false
};
const registered = [registeredSlash, registeredMessage];

describe('syncCommands', () => {
	it("n'envoie rien si les commandes sont identiques", async () => {
		const { guild, fetch, set } = fakeCommandGuild(registered);

		await expect(syncCommands(guild, modules, i18n)).resolves.toBe('unchanged');
		expect(set).not.toHaveBeenCalled();
		expect(fetch).toHaveBeenCalledWith({ withLocalizations: true });
	});

	it("n'envoie rien sans module ni commande", async () => {
		const { guild, set } = fakeCommandGuild([]);

		await expect(syncCommands(guild, [], i18n)).resolves.toBe('unchanged');
		expect(set).not.toHaveBeenCalled();
	});

	it('envoie tout en une fois, masqué aux non-administrateurs', async () => {
		const { guild, set } = fakeCommandGuild([]);

		await expect(syncCommands(guild, modules, i18n)).resolves.toBe('updated');

		expect(set).toHaveBeenCalledTimes(1);
		const [sent] = set.mock.calls[0] ?? [];
		expect(sent).toMatchObject([
			{ name: 'clear', description, default_member_permissions: '0' },
			{ name: 'Créer une tâche', type: ApplicationCommandType.Message }
		]);
		expect(sent?.[1]).not.toHaveProperty('description');
		expect(sent?.[1]).toHaveProperty('default_member_permissions', '0');
	});

	it("reconnaît au démarrage suivant ce qu'il vient d'envoyer", async () => {
		const first = fakeCommandGuild([]);
		await syncCommands(first.guild, modules, i18n);
		const second = fakeCommandGuild(asRegistered(first.set.mock.calls[0]?.[0] ?? []));

		await expect(syncCommands(second.guild, modules, i18n)).resolves.toBe('unchanged');
	});

	const [motif, nombre, salon] = registeredSlash.options;
	it.each([
		['une description changée', { description: 'Ancien texte' }],
		['une permission par défaut absente', { default_member_permissions: null }],
		['une autre permission par défaut', { default_member_permissions: '8' }],
		['une option en moins', { options: [motif, nombre] }],
		['un autre ordre des options', { options: [nombre, motif, salon] }],
		['une option changée', { options: [{ ...motif, description: 'Avant' }, nombre, salon] }],
		['une traduction disparue depuis', { description_localizations: { 'en-GB': 'Old' } }],
		['un autre type', { type: ApplicationCommandType.User }]
	])('envoie une seule fois pour %s', async (_label, change) => {
		const { guild, set } = fakeCommandGuild([{ ...registeredSlash, ...change }, registeredMessage]);

		await expect(syncCommands(guild, modules, i18n)).resolves.toBe('updated');
		expect(set).toHaveBeenCalledTimes(1);
	});

	it.each([
		['une commande à ajouter', [registeredSlash]],
		['une commande à retirer', [...registered, { ...registeredSlash, name: 'ancienne' }]]
	])('envoie une seule fois pour %s', async (_label, existing) => {
		const { guild, set } = fakeCommandGuild(existing);

		await expect(syncCommands(guild, modules, i18n)).resolves.toBe('updated');
		expect(set).toHaveBeenCalledTimes(1);
	});

	it("retire les commandes restantes quand il n'y a plus de module", async () => {
		const { guild, set } = fakeCommandGuild(registered);

		await expect(syncCommands(guild, [], i18n)).resolves.toBe('updated');
		expect(set.mock.calls).toEqual([[[]]]);
	});

	it('ne traduit que les langues dont le texte diffère du français', async () => {
		const translated: I18n = {
			public: i18n.public,
			forLocale: (locale) => (key) => (locale === 'en-GB' ? 'Unavailable' : i18n.public(key))
		};
		const { guild, set } = fakeCommandGuild([]);

		await syncCommands(guild, modules, translated);

		expect(set.mock.calls[0]?.[0][0]).toMatchObject({
			description,
			description_localizations: { 'en-GB': 'Unavailable' }
		});
		expect(set.mock.calls[0]?.[0][0]).not.toHaveProperty('description_localizations.en-US');
	});
});
