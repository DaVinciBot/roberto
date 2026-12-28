import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Fichiers de secrets jetables pour les tests. */
export function createSecretFiles(): {
	fileWith: (content: string) => string;
	missing: () => string;
	cleanup: () => void;
} {
	const directory = mkdtempSync(join(tmpdir(), 'roberto-'));
	let count = 0;
	return {
		fileWith(content) {
			count += 1;
			const path = join(directory, `secret-${String(count)}`);
			writeFileSync(path, content);
			return path;
		},
		missing: () => join(directory, 'absent'),
		cleanup: () => {
			rmSync(directory, { recursive: true, force: true });
		}
	};
}
