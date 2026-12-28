import { describe, expect, it, vi } from 'vitest';
import type { AuditEntry } from '../../../src/core/audit.js';
import { TransientError } from '../../../src/core/errors.js';
import { createAccounts } from '../../../src/modules/tasks/accounts.js';
import { createMemoryRepository } from '../../support/memoryRepository.js';

const ada = { discordId: '4000', notionId: 'notion-ada' };

function setup() {
	const entries: AuditEntry[] = [];
	const repository = createMemoryRepository().accounts;
	const accounts = createAccounts({
		repository,
		audit: { record: (entry) => Promise.resolve(void entries.push(entry)) }
	});
	return { entries, repository, accounts };
}

const entry = (action: string, result: string, notionId = 'notion-ada') => ({
	actorId: '1',
	action,
	target: '4000',
	result,
	details: { notionId }
});

describe('accounts', () => {
	it('charge les associations de la base, dans les deux sens', async () => {
		const { accounts, repository } = setup();
		await repository.link(ada);
		expect(accounts.notionIdOf('4000')).toBeUndefined();

		await accounts.load();

		expect(accounts.notionIdOf('4000')).toBe('notion-ada');
		expect(accounts.discordIdOf('notion-ada')).toBe('4000');
	});

	it('associe puis retire, et audite les deux', async () => {
		const { accounts, entries } = setup();

		await expect(accounts.link('1', ada)).resolves.toBe('linked');
		expect(accounts.notionIdOf('4000')).toBe('notion-ada');
		await expect(accounts.unlink('1', '4000')).resolves.toBe(true);

		expect(accounts.notionIdOf('4000')).toBeUndefined();
		expect(accounts.discordIdOf('notion-ada')).toBeUndefined();
		expect(entries).toEqual([entry('account.link', 'success'), entry('account.unlink', 'success')]);
	});

	it("n'écrase rien, et audite l'échec", async () => {
		const { accounts, entries } = setup();
		await accounts.link('1', ada);

		await expect(accounts.link('1', { ...ada, notionId: 'notion-emile' })).resolves.toBe(
			'alreadyLinked'
		);

		expect(accounts.notionIdOf('4000')).toBe('notion-ada');
		expect(entries[1]).toEqual(entry('account.link', 'failure', 'notion-emile'));
	});

	it("audite comme un échec le retrait d'un compte qui n'est pas associé", async () => {
		const { accounts, entries } = setup();

		await expect(accounts.unlink('1', '4000')).resolves.toBe(false);

		expect(entries).toEqual([
			{ actorId: '1', action: 'account.unlink', target: '4000', result: 'failure' }
		]);
	});

	it.each(['link', 'unlink'] as const)(
		'%s : la mémoire ne change pas sans confirmation de la base, et l’échec est audité',
		async (action) => {
			const { accounts, repository, entries } = setup();
			if (action === 'unlink') {
				await accounts.link('1', ada);
			}
			const error = new TransientError('base indisponible');
			vi.spyOn(repository, action).mockRejectedValueOnce(error);
			const before = accounts.notionIdOf('4000');

			const call =
				action === 'link' ? accounts.link('1', ada) : accounts.unlink('1', ada.discordId);

			await expect(call).rejects.toBe(error);
			expect(accounts.notionIdOf('4000')).toBe(before);
			expect(entries.at(-1)).toEqual(entry(`account.${action}`, 'failure'));
		}
	);
});
