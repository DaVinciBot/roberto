/* Configuration et dépendances inertes : construire les modules sans environnement ni service. */

import type { Config } from '../src/core/config.js';
import { createLogger } from '../src/core/logger.js';
import type { ModuleDeps } from '../src/discord/definitions.js';

export const config: Config = {
	port: 3000,
	logLevel: 'fatal',
	discord: { token: '', guildId: '', bureauRoleId: '' },
	// Le client de Supabase refuse une adresse vide ; rien n'y est envoyé.
	supabase: { url: 'https://inerte.invalid', serviceRoleKey: 'inerte' },
	alertWebhookUrl: '',
	// Pour que la page des permissions décrive aussi les modules facultatifs.
	tasks: { notionToken: '', tasksSourceId: '', polesSourceId: '', boardCategoryIds: [] }
};

export const moduleDeps: Omit<ModuleDeps, 't'> = {
	alerter: { alert: () => Promise.resolve() },
	audit: { record: () => Promise.resolve() },
	now: () => new Date(),
	logger: createLogger('fatal', { write: () => undefined })
};
