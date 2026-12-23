import { describe, expect, it } from 'vitest';
import { createI18n } from '../../src/core/i18n.js';
import type { SlashCommandDefinition } from '../../src/discord/definitions.js';
import { syncCommands } from '../../src/discord/sync.js';
import { asRegistered, fakeCommandGuild } from '../support/discord.js';
import { command, moduleOf } from './fixtures.js';

const i18n = createI18n({});

type Build = NonNullable<SlashCommandDefinition['build']>;

interface Variant {
	readonly autocomplete?: boolean;
	readonly min?: number;
	readonly choice?: string;
}

/** Les formes d'options que les commandes à venir emploieront. */
function options({ autocomplete = true, min = 1, choice = 'haute' }: Variant = {}): Build {
	return (builder) => {
		builder
			.addStringOption((option) => {
				option.setName('titre').setDescription('Quoi');
				return autocomplete ? option.setAutocomplete(true) : option;
			})
			.addUserOption((option) => option.setName('personne').setDescription('Qui'))
			.addIntegerOption((option) => {
				option.setName('jours').setDescription('Combien').setMaxValue(30);
				return min > 0 ? option.setMinValue(min) : option;
			})
			.addStringOption((option) =>
				option
					.setName('priorite')
					.setDescription('Urgence')
					.addChoices({ name: choice, value: choice }, { name: 'basse', value: 'basse' })
			);
	};
}

const subcommands: Build = (builder) => {
	builder
		.addSubcommand((sub) => sub.setName('liste').setDescription('Tout voir'))
		.addSubcommand((sub) =>
			sub
				.setName('voir')
				.setDescription('Une seule')
				.addStringOption((option) => option.setName('id').setDescription('Laquelle'))
		)
		.addSubcommandGroup((group) =>
			group
				.setName('pole')
				.setDescription('Par pôle')
				.addSubcommand((sub) => sub.setName('liste').setDescription('Les pôles'))
		);
};

function modulesWith(build: Build) {
	return [moduleOf({ commands: [{ ...command, build }] })];
}

/** Ce que Discord garderait des commandes construites par `build`. */
async function registeredFor(build: Build): Promise<object[]> {
	const { guild, set } = fakeCommandGuild([]);
	await syncCommands(guild, modulesWith(build), i18n);
	return asRegistered(set.mock.calls[0]?.[0] ?? []);
}

/** Réécrit les champs d'une réponse, à toute profondeur. */
function reshape(registered: object[], change: (value: Record<string, unknown>) => void): object[] {
	return JSON.parse(JSON.stringify(registered), (_key, value: unknown) => {
		if (typeof value === 'object' && value !== null && 'type' in value) {
			change(value);
		}
		return value;
	}) as object[];
}

/** Discord omet les champs vides ou faux. */
function omitted(registered: object[]): object[] {
	return reshape(registered, (value) => {
		if (value.autocomplete === false) {
			delete value.autocomplete;
		}
		if (Array.isArray(value.options) && value.options.length === 0) {
			delete value.options;
		}
	});
}

/** Discord les renvoie tous. Les types 1 et 2 sont les sous-commandes et leurs groupes. */
function returned(registered: object[]): object[] {
	return reshape(registered, (value) => {
		if (value.type === 1 || value.type === 2) {
			value.options ??= [];
		} else if (typeof value.name === 'string' && !('default_member_permissions' in value)) {
			value.autocomplete ??= false;
		}
	});
}

const explicitlyNotCompleted: Build = (builder) => {
	builder.addStringOption((option) =>
		option.setName('titre').setDescription('Quoi').setAutocomplete(false)
	);
};

describe("syncCommands, formes d'options", () => {
	describe.each([
		['des options simples', options()],
		['des sous-commandes et un groupe', subcommands],
		['un setAutocomplete(false) explicite', explicitlyNotCompleted]
	])('avec %s', (_label, build) => {
		it.each([
			['omet les champs vides', omitted],
			['les renvoie', returned]
		])('ne renvoie rien quand Discord %s', async (_shape, shape) => {
			const { guild, set } = fakeCommandGuild(shape(await registeredFor(build)));

			await expect(syncCommands(guild, modulesWith(build), i18n)).resolves.toBe('unchanged');
			expect(set).not.toHaveBeenCalled();
		});
	});

	it.each([
		['un minimum retiré', options(), options({ min: 0 })],
		['une autocomplétion retirée', options(), options({ autocomplete: false })],
		['une autocomplétion ajoutée', options({ autocomplete: false }), options()],
		['des choix changés', options(), options({ choice: 'urgente' })]
	])('envoie pour %s', async (_label, before, after) => {
		for (const shape of [omitted, returned]) {
			const { guild } = fakeCommandGuild(shape(await registeredFor(before)));

			await expect(syncCommands(guild, modulesWith(after), i18n)).resolves.toBe('updated');
		}
	});
});

describe('syncCommands, réglages imposés', () => {
	const overriding: Build = (builder) => {
		builder
			.setName('autre')
			.setDescription('Autre texte')
			.setDescriptionLocalizations({ 'en-GB': 'Other' })
			.setDefaultMemberPermissions(8n);
	};

	it('garde nom, description et permission par défaut quoi que fasse build', async () => {
		const [sent] = await registeredFor(overriding);

		expect(sent).toMatchObject({
			name: 'clear',
			description: i18n.public('core:error.unavailable'),
			description_localizations: null,
			default_member_permissions: '0'
		});
	});

	const restricted: Build = (builder) => {
		builder.setNSFW(true);
	};
	const open: Build = () => undefined;

	it("envoie quand une restriction d'âge est retirée", async () => {
		const { guild } = fakeCommandGuild(await registeredFor(restricted));

		await expect(syncCommands(guild, modulesWith(open), i18n)).resolves.toBe('updated');
	});

	it('laisse build restreindre par âge, sans renvoyer ensuite', async () => {
		const { guild } = fakeCommandGuild(await registeredFor(restricted));

		await expect(syncCommands(guild, modulesWith(restricted), i18n)).resolves.toBe('unchanged');
	});
});
