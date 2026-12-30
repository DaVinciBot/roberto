import { describe, expect, it } from 'vitest';
import type { TasksRepository } from '../../src/modules/tasks/repository.js';
import { settingsContract } from './settingsContract.js';

export type CreateRepository = () => Promise<TasksRepository>;

const ada = { discordId: '101', notionId: 'notion-101' };
const bob = { discordId: '102', notionId: 'notion-102' };
const board = { poleId: 'pole-1', channelId: '201', messageId: '301' };

function accountsContract(create: CreateRepository): void {
	describe('accounts', () => {
		it('associe, liste et dissocie', async () => {
			const { accounts } = await create();

			expect(await accounts.list()).toStrictEqual([]);
			expect(await accounts.link(ada)).toBe('linked');
			expect(await accounts.link(bob)).toBe('linked');
			expect(await accounts.list()).toStrictEqual([ada, bob]);
			expect(await accounts.unlink(ada.discordId)).toBe(true);
			expect(await accounts.unlink(ada.discordId)).toBe(false);
			expect(await accounts.list()).toStrictEqual([bob]);
		});

		it("n'écrase jamais une association, d'un côté comme de l'autre", async () => {
			const { accounts } = await create();
			await accounts.link(ada);

			expect(await accounts.link({ ...bob, notionId: ada.notionId })).toBe('alreadyLinked');
			expect(await accounts.link({ ...ada, notionId: bob.notionId })).toBe('alreadyLinked');
			expect(await accounts.link(ada)).toBe('alreadyLinked');
			expect(await accounts.list()).toStrictEqual([ada]);
		});

		it("n'en accepte qu'une de deux associations simultanées", async () => {
			const { accounts } = await create();

			const results = await Promise.all([
				accounts.link(ada),
				accounts.link({ ...bob, notionId: ada.notionId })
			]);

			expect(results.toSorted()).toStrictEqual(['alreadyLinked', 'linked']);
			expect(await accounts.list()).toHaveLength(1);
		});

		it("n'en accepte qu'une de deux associations simultanées d'un même membre", async () => {
			const { accounts } = await create();

			const results = await Promise.all([
				accounts.link(ada),
				accounts.link({ ...ada, notionId: bob.notionId })
			]);

			expect(results.toSorted()).toStrictEqual(['alreadyLinked', 'linked']);
			expect(await accounts.list()).toHaveLength(1);
		});

		it('efface en dissociant les réglages du membre, pas ses rappels envoyés', async () => {
			const { accounts, settings, reminders, dmFailures } = await create();
			for (const account of [ada, bob]) {
				await accounts.link(account);
				await settings.saveMember(account.discordId, { hour: 7 });
				await reminders.record(account.discordId, '2026-01-01', 'dm', 'sent');
				await dmFailures.claimNotice(account.discordId);
			}

			expect(await accounts.unlink(ada.discordId)).toBe(true);

			expect(await settings.member(ada.discordId)).toBeUndefined();
			expect(await dmFailures.claimNotice(ada.discordId)).toBe(true);
			expect(await reminders.wasSent(ada.discordId, '2026-01-01', 'dm')).toBe(true);
			expect(await settings.member(bob.discordId)).toStrictEqual({ hour: 7 });
			expect(await dmFailures.claimNotice(bob.discordId)).toBe(false);
		});

		it('garde dans la liste un compte marqué parti', async () => {
			const { accounts } = await create();
			await accounts.link(ada);

			await accounts.markLeft(ada.discordId, '2026-01-10');
			await accounts.markLeft('999', '2026-01-10');

			expect(await accounts.list()).toStrictEqual([ada]);
		});
	});
}

function purgeContract(create: CreateRepository): void {
	describe('accounts.purgeLeftBefore', () => {
		it('efface les seuls partis avant le jour, avec leurs réglages et rappels', async () => {
			const { accounts, settings, reminders, dmFailures } = await create();
			await accounts.link(ada);
			await accounts.link(bob);
			for (const { discordId } of [ada, bob]) {
				await settings.saveMember(discordId, { hour: 7 });
				await reminders.record(discordId, '2026-01-01', 'dm', 'sent');
				await dmFailures.claimNotice(discordId);
			}
			await accounts.markLeft(ada.discordId, '2026-01-09');
			await accounts.markLeft(bob.discordId, '2026-01-10');

			expect(await accounts.purgeLeftBefore('2026-01-10')).toBe(1);

			expect(await accounts.list()).toStrictEqual([bob]);
			expect(await settings.member(ada.discordId)).toBeUndefined();
			expect(await reminders.wasSent(ada.discordId, '2026-01-01', 'dm')).toBe(false);
			expect(await dmFailures.claimNotice(ada.discordId)).toBe(true);
			expect(await settings.member(bob.discordId)).toStrictEqual({ hour: 7 });
			expect(await reminders.wasSent(bob.discordId, '2026-01-01', 'dm')).toBe(true);
			expect(await dmFailures.claimNotice(bob.discordId)).toBe(false);
			expect(await accounts.purgeLeftBefore('2026-01-10')).toBe(0);
		});

		it('épargne les comptes désignés, avec leurs réglages et rappels', async () => {
			const { accounts, settings, reminders } = await create();
			for (const account of [ada, bob]) {
				await accounts.link(account);
				await settings.saveMember(account.discordId, { hour: 7 });
				await reminders.record(account.discordId, '2026-01-01', 'dm', 'sent');
				await accounts.markLeft(account.discordId, '2026-01-01');
			}

			expect(await accounts.purgeLeftBefore('2026-02-01', [ada.discordId, '999'])).toBe(1);

			expect(await accounts.list()).toStrictEqual([ada]);
			expect(await settings.member(ada.discordId)).toStrictEqual({ hour: 7 });
			expect(await reminders.wasSent(ada.discordId, '2026-01-01', 'dm')).toBe(true);
			// Épargné une fois, pas pour toujours.
			expect(await accounts.purgeLeftBefore('2026-02-01')).toBe(1);
		});

		it("ne recule pas un départ déjà noté, et null l'efface", async () => {
			const { accounts } = await create();
			await accounts.link(ada);
			await accounts.link(bob);
			await accounts.markLeft(ada.discordId, '2026-01-01');
			await accounts.markLeft(ada.discordId, '2026-03-01');
			await accounts.markLeft(bob.discordId, '2026-01-01');
			await accounts.markLeft(bob.discordId, null);

			expect(await accounts.purgeLeftBefore('2026-02-01')).toBe(1);
			expect(await accounts.list()).toStrictEqual([bob]);
		});
	});
}

function boardsContract(create: CreateRepository): void {
	describe('boards', () => {
		it("enregistre, remplace et retire le tableau d'un pôle", async () => {
			const { boards } = await create();

			await boards.save(board);
			await boards.save({ ...board, messageId: '302' });
			expect(await boards.list()).toStrictEqual([{ ...board, messageId: '302' }]);
			await boards.remove(board.poleId);
			await boards.remove(board.poleId);
			expect(await boards.list()).toStrictEqual([]);
		});

		it('refuse un salon déjà pris par un autre pôle', async () => {
			const { boards } = await create();
			await boards.save(board);

			await expect(boards.save({ ...board, poleId: 'pole-2' })).rejects.toMatchObject({
				name: 'DataError',
				code: '23505'
			});
			expect(await boards.list()).toStrictEqual([board]);
		});
	});
}

function remindersContract(create: CreateRepository): void {
	describe('reminders', () => {
		it('ne tient pour envoyé que le résultat « sent », mis à jour au second passage', async () => {
			const { reminders } = await create();
			const sent = () => reminders.wasSent('101', '2026-01-05', 'dm');

			expect(await sent()).toBe(false);
			await reminders.record('101', '2026-01-05', 'dm', 'failed');
			expect(await sent()).toBe(false);
			await reminders.record('101', '2026-01-05', 'dm', 'sent');
			expect(await sent()).toBe(true);
		});

		it('ne tient plus pour envoyé un rappel repassé à « failed »', async () => {
			const { reminders } = await create();
			await reminders.record('101', '2026-01-05', 'dm', 'sent');

			await reminders.record('101', '2026-01-05', 'dm', 'failed');

			expect(await reminders.wasSent('101', '2026-01-05', 'dm')).toBe(false);
		});

		it('distingue membre, jour et destination', async () => {
			const { reminders } = await create();
			await reminders.record('101', '2026-01-05', 'channel:201', 'sent');

			expect(await reminders.wasSent('101', '2026-01-05', 'channel:201')).toBe(true);
			expect(await reminders.wasSent('101', '2026-01-05', 'channel:202')).toBe(false);
			expect(await reminders.wasSent('101', '2026-01-06', 'channel:201')).toBe(false);
			expect(await reminders.wasSent('102', '2026-01-05', 'channel:201')).toBe(false);
		});

		it('refuse une destination inconnue', async () => {
			const { reminders } = await create();

			await expect(reminders.record('101', '2026-01-05', 'channel', 'sent')).rejects.toMatchObject({
				name: 'DataError',
				code: '23514'
			});
		});

		it('purge les rappels strictement antérieurs', async () => {
			const { reminders } = await create();
			await reminders.record('101', '2026-01-04', 'dm', 'sent');
			await reminders.record('101', '2026-01-05', 'dm', 'sent');

			await reminders.purgeBefore('2026-01-05');

			expect(await reminders.wasSent('101', '2026-01-04', 'dm')).toBe(false);
			expect(await reminders.wasSent('101', '2026-01-05', 'dm')).toBe(true);
		});
	});
}

function completionsContract(create: CreateRepository): void {
	describe('completions', () => {
		it('ne rend que les tâches finies strictement avant le jour', async () => {
			const { completions } = await create();
			await completions.seen('page-a', '2026-01-04');
			await completions.seen('page-b', '2026-01-05');

			expect(await completions.dueBefore('2026-01-05')).toStrictEqual(['page-a']);
		});

		it("garde la première date vue, jusqu'à l'oubli", async () => {
			const { completions } = await create();
			await completions.seen('page-a', '2026-01-04');
			await completions.seen('page-a', '2026-01-09');
			expect(await completions.dueBefore('2026-01-05')).toStrictEqual(['page-a']);

			await completions.forget('page-a');

			expect(await completions.dueBefore('2026-02-01')).toStrictEqual([]);
		});

		it('rend plus de mille tâches sans en perdre', async () => {
			const { completions } = await create();
			const ids = Array.from({ length: 1005 }, (_, i) => `page-${String(i).padStart(4, '0')}`);
			for (let start = 0; start < ids.length; start += 50) {
				await Promise.all(
					ids.slice(start, start + 50).map((id) => completions.seen(id, '2026-01-01'))
				);
			}

			expect(await completions.dueBefore('2026-01-02')).toStrictEqual(ids);
		}, 60_000);
	});
}

/**
 * Le même comportement attendu de la mémoire et de la base. Un écart entre les deux
 * ne se voit que si les essais sur la base locale sont lancés.
 */
export function repositoryContract(create: CreateRepository): void {
	accountsContract(create);
	purgeContract(create);
	boardsContract(create);
	settingsContract(create);
	remindersContract(create);
	completionsContract(create);
}
