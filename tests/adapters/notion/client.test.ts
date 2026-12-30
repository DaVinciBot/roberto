import { inspect } from 'node:util';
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

describe('identifiant refusé par le SDK', () => {
	it.each(['retried', 'once'] as const)('%s le traduit sans le citer ni réessayer', async (how) => {
		const { notion, sleep } = setup();
		const call = vi.fn(() => notion.client.pages.retrieve({ page_id: '../secret-cité' }));

		const failure: unknown = await notion[how]('essai', call).catch((error: unknown) => error);

		expect(failure).toBeInstanceOf(DataError);
		expect(failure).toMatchObject({ code: 'notionhq_client_invalid_path_parameter' });
		expect(inspect(failure)).not.toContain('secret-cité');
		expect(call).toHaveBeenCalledOnce();
		expect(sleep).not.toHaveBeenCalled();
	});
});
