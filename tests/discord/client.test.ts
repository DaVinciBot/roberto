import { GatewayIntentBits, IntentsBitField } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { createClient } from '../../src/discord/client.js';

describe('createClient', () => {
	it("ne demande que l'intent Guilds", () => {
		const { intents } = createClient().options;

		expect(new IntentsBitField(intents).bitfield).toBe(GatewayIntentBits.Guilds);
	});

	it('ne mentionne personne par défaut', () => {
		expect(createClient().options.allowedMentions).toEqual({ parse: [] });
	});

	it("n'active aucun partial", () => {
		expect(createClient().options.partials ?? []).toEqual([]);
	});
});
