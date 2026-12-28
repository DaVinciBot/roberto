/* Configuration et dépendances inertes : construire les modules sans environnement ni service. */

import type { Config } from '../src/core/config.js';
import { createLogger } from '../src/core/logger.js';
import type { ModuleDeps } from '../src/discord/definitions.js';

export const config: Config = {
	port: 3000,
	logLevel: 'fatal',
	discord: { token: '', guildId: '', bureauRoleId: '' },
	supabase: { url: '', serviceRoleKey: '' },
	alertWebhookUrl: ''
};

export const moduleDeps: Omit<ModuleDeps, 't'> = {
	alerter: { alert: () => Promise.resolve() },
	audit: { record: () => Promise.resolve() },
	now: () => new Date(),
	logger: createLogger('fatal', { write: () => undefined })
};
