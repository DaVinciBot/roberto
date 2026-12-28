/* Écrit `docs/permissions.md` : `pnpm docs:permissions`. */

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Config } from '../src/core/config.js';
import { createLogger } from '../src/core/logger.js';
import type { ModuleDeps } from '../src/discord/definitions.js';
import { renderPermissions } from '../src/discord/permissionsPage.js';
import { buildModules } from '../src/wiring.js';

const PAGE = fileURLToPath(new URL('../docs/permissions.md', import.meta.url));

/** La page ne dépend que des déclarations : ni environnement, ni service. */
const CONFIG: Config = {
	port: 3000,
	logLevel: 'fatal',
	discord: { token: '', guildId: '', bureauRoleId: '' },
	supabase: { url: '', serviceRoleKey: '' },
	alertWebhookUrl: ''
};

const DEPS: ModuleDeps = {
	alerter: { alert: () => Promise.resolve() },
	audit: { record: () => Promise.resolve() },
	t: (key) => key,
	now: () => new Date(0),
	logger: createLogger('fatal', { write: () => undefined })
};

export function permissionsPage(): string {
	return renderPermissions(buildModules(CONFIG, DEPS));
}

export function writePermissionsPage(path: string): void {
	writeFileSync(path, permissionsPage());
}

// Lancé, le script écrit ; importé, il ne fait rien.
if (import.meta.main) {
	writePermissionsPage(PAGE);
}
