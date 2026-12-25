import { GatewayIntentBits, IntentsBitField } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { clientIntents, createClient } from '../../src/discord/client.js';
import { command, job, moduleOf } from './fixtures.js';

/** Un intent que le catalogue n'a pas encore, pour voir qu'il est bien dérivé. */
const members = Object.fromEntries([['GuildMembers', 'Suivre les arrivées']]);
const guilds = { Guilds: 'Lire les salons' };

describe('clientIntents', () => {
	it('demande Guilds sans module', () => {
		expect(clientIntents([])).toEqual([GatewayIntentBits.Guilds]);
	});

	it('ajoute les intents déclarés par les fonctions, sans doublon', () => {
		const modules = [
			moduleOf({ commands: [{ ...command, intents: guilds }] }),
			moduleOf({ jobs: [{ ...job, intents: members }] }),
			moduleOf({ jobs: [{ ...job, intents: { ...guilds, ...members } }] })
		];

		expect(clientIntents(modules)).toEqual([
			GatewayIntentBits.Guilds,
			GatewayIntentBits.GuildMembers
		]);
	});
});

describe('createClient', () => {
	it('demande les intents dérivés des modules', () => {
		const { intents } = createClient([moduleOf({ jobs: [{ ...job, intents: members }] })]).options;

		expect(new IntentsBitField(intents).bitfield).toBe(
			GatewayIntentBits.Guilds | GatewayIntentBits.GuildMembers
		);
	});

	it('ne mentionne personne par défaut', () => {
		expect(createClient([]).options.allowedMentions).toEqual({ parse: [] });
	});

	it("n'active aucun partial", () => {
		expect(createClient([]).options.partials ?? []).toEqual([]);
	});
});
