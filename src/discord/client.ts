import { Client, type GatewayIntentBits } from 'discord.js';
import { INTENT_BITS, requiredIntents, type ModuleDefinition } from './definitions.js';

export function clientIntents(modules: readonly ModuleDefinition[]): GatewayIntentBits[] {
	return requiredIntents(modules).map((name) => INTENT_BITS[name]);
}

/** Client qui ne reçoit que ce que les modules déclarent et ne mentionne personne sans le demander. */
export function createClient(modules: readonly ModuleDefinition[]): Client {
	return new Client({ intents: clientIntents(modules), allowedMentions: { parse: [] } });
}
