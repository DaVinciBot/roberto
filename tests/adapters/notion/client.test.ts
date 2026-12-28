import { describe, expect, it, vi } from 'vitest';
import { createNotionClient } from '../../../src/adapters/notion/client.js';
import { DataError } from '../../../src/core/errors.js';
import { captureLogger } from '../support.js';

function setup() {
	const sleep = vi.fn<(ms: number) => Promise<void>>(() => Promise.resolve());
	const { logger } = captureLogger();
	const notion = createNotionClient('jeton', { logger, sleep, fetch: vi.fn<typeof fetch>() });
	return { notion, sleep };
}

describe('retried', () => {
	it.each([new DataError('champ inattendu', 'unexpected_property'), new TypeError('bogue')])(
		'laisse passer %o sans le réessayer ni le traduire',
		async (error) => {
			const { notion, sleep } = setup();
			const call = vi.fn(() => Promise.reject(error));

			await expect(notion.retried('essai', call)).rejects.toBe(error);
			expect(call).toHaveBeenCalledOnce();
			expect(sleep).not.toHaveBeenCalled();
		}
	);
});
