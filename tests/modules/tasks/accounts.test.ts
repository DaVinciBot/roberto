import { describe, expect, it, vi } from 'vitest';
import type { AuditEntry } from '../../../src/core/audit.js';
import { TransientError } from '../../../src/core/errors.js';
import { createAccounts } from '../../../src/modules/tasks/accounts.js';
import { createMemoryRepository } from '../../support/memoryRepository.js';
import { deferred, settle } from '../../support/memoryStore.js';
import { moduleDeps } from '../../support/modules.js';

const ada = { discordId: '4000', notionId: 'notion-ada' };

function setup() {
	const entries: AuditEntry[] = [];
	const repository = createMemoryRepository().accounts;
	const accounts = createAccounts({
		...moduleDeps,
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

/** Le travail est fait, mais sa réponse se perd. */
function loseResponse(repository: ReturnType<typeof setup>['repository'], on: 'link' | 'unlink') {
	const lost = new TransientError('réponse perdue');
	if (on === 'link') {
		const link = repository.link.bind(repository);
		vi.spyOn(repository, 'link').mockImplementationOnce(async (account) => {
			await link(account);
			throw lost;
		});
	} else {
		const unlink = repository.unlink.bind(repository);
		vi.spyOn(repository, 'unlink').mockImplementationOnce(async (discordId) => {
			await unlink(discordId);
			throw lost;
		});
	}
	return lost;
}

describe('mémoire relue', () => {
	it("apprend une association dont la réponse s'est perdue", async () => {
		const { accounts, repository, entries } = setup();
		const lost = loseResponse(repository, 'link');

		await expect(accounts.link('1', ada)).rejects.toBe(lost);

		expect(accounts.notionIdOf('4000')).toBe('notion-ada');
		expect(entries).toEqual([entry('account.link', 'failure')]);
	});

	it('oublie une association dont le retrait a perdu sa réponse', async () => {
		const { accounts, repository } = setup();
		await accounts.link('1', ada);
		const lost = loseResponse(repository, 'unlink');

		await expect(accounts.unlink('1', '4000')).rejects.toBe(lost);

		expect(accounts.notionIdOf('4000')).toBeUndefined();
	});

	it('relit après un refus de la base', async () => {
		const { accounts, repository } = setup();
		await repository.link(ada);

		await expect(accounts.link('1', ada)).resolves.toBe('alreadyLinked');

		expect(accounts.discordIdOf('notion-ada')).toBe('4000');
	});

	it.each(['alreadyLinked', 'un échec'])(
		"garde l'ancienne carte et le résultat quand la relecture après %s échoue",
		async (after) => {
			const { accounts, repository } = setup();
			await accounts.link('1', ada);
			vi.spyOn(repository, 'list').mockRejectedValueOnce(new TransientError('relecture'));
			const lost = new TransientError('écriture');
			if (after === 'un échec') {
				vi.spyOn(repository, 'link').mockRejectedValueOnce(lost);
				await expect(accounts.link('1', ada)).rejects.toBe(lost);
			} else {
				await expect(accounts.link('1', ada)).resolves.toBe('alreadyLinked');
			}

			expect(accounts.notionIdOf('4000')).toBe('notion-ada');
		}
	);
});

describe('une opération à la fois', () => {
	it("n'envoie la suivante qu'après la réponse de la précédente", async () => {
		const { accounts, repository } = setup();
		const link = repository.link.bind(repository);
		const gate = deferred();
		vi.spyOn(repository, 'link').mockImplementationOnce(async (account) => {
			const result = await link(account);
			await gate.promise;
			return result;
		});
		const unlink = vi.spyOn(repository, 'unlink');
		const list = vi.spyOn(repository, 'list');

		const linking = accounts.link('1', ada);
		const unlinking = accounts.unlink('1', '4000');
		const loading = accounts.load();
		await settle();
		expect(unlink).not.toHaveBeenCalled();
		expect(list).not.toHaveBeenCalled();
		gate.release();
		await Promise.all([linking, unlinking, loading]);

		expect(accounts.notionIdOf('4000')).toBeUndefined();
	});

	it("n'attend pas l'audit, et un échec ne bloque pas la suivante", async () => {
		const repository = createMemoryRepository().accounts;
		const accounts = createAccounts({
			...moduleDeps,
			repository,
			audit: { record: () => new Promise<void>(() => undefined) }
		});
		vi.spyOn(repository, 'link').mockRejectedValueOnce(new TransientError('panne'));
		const list = vi.spyOn(repository, 'list');

		void accounts.link('1', ada).catch(() => undefined);
		void accounts.link('1', ada);
		await settle();

		expect(accounts.notionIdOf('4000')).toBe('notion-ada');
		expect(list).toHaveBeenCalledOnce();
	});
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
		"%s : la mémoire ne change pas sans confirmation de la base, et l'échec est audité",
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
