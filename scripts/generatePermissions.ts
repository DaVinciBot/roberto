/* Écrit `docs/permissions.md` : `pnpm docs:permissions`. */

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ModuleDeps } from '../src/discord/definitions.js';
import { renderPermissions } from '../src/discord/permissionsPage.js';
import { buildModules } from '../src/wiring.js';
import { config, moduleDeps } from './inert.js';

const PAGE = fileURLToPath(new URL('../docs/permissions.md', import.meta.url));

/** La page ne dépend que des déclarations : ni environnement, ni service. */
const DEPS: ModuleDeps = { ...moduleDeps, t: (key) => key, now: () => new Date(0) };

export function permissionsPage(): string {
	return renderPermissions(buildModules(config, DEPS));
}

export function writePermissionsPage(path: string): void {
	writeFileSync(path, permissionsPage());
}

// Lancé, le script écrit ; importé, il ne fait rien.
if (import.meta.main) {
	writePermissionsPage(PAGE);
}
