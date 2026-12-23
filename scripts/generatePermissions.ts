/* Écrit `docs/permissions.md` : `pnpm docs:permissions`. */

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderPermissions } from '../src/discord/permissionsPage.js';
import { buildModules } from '../src/wiring.js';

const PAGE = fileURLToPath(new URL('../docs/permissions.md', import.meta.url));

export function writePermissionsPage(path: string): void {
	writeFileSync(path, renderPermissions(buildModules()));
}

// Lancé, le script écrit ; importé, il ne fait rien.
if (import.meta.main) {
	writePermissionsPage(PAGE);
}
