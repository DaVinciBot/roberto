import { Client, GatewayIntentBits } from 'discord.js';

/** Client qui ne reçoit que le strict nécessaire et ne mentionne personne sans le demander. */
export function createClient(): Client {
	return new Client({ intents: [GatewayIntentBits.Guilds], allowedMentions: { parse: [] } });
}
