import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type BureauSettings } from '../../src/modules/tasks/domain/settings.js';
import type { CreateRepository } from './repositoryContract.js';

const full: BureauSettings = {
	enabled: true,
	hour: 0,
	daysBefore: [],
	overdueWeekdays: [1, 7],
	destination: 'both',
	assignmentNotice: false
};

export function settingsContract(create: CreateRepository): void {
	describe('settings', () => {
		it('rend les valeurs par défaut, puis les réglages du bureau enregistrés', async () => {
			const { settings } = await create();

			expect(await settings.bureau()).toStrictEqual(DEFAULT_SETTINGS);
			await settings.saveBureau(full);
			expect(await settings.bureau()).toStrictEqual(full);
			await settings.saveBureau({ ...full, hour: 12 });
			expect(await settings.bureau()).toStrictEqual({ ...full, hour: 12 });
		});

		it('ne rend que les réglages personnels donnés', async () => {
			const { settings } = await create();

			expect(await settings.member('101')).toBeUndefined();
			await settings.saveMember('101', full);
			expect(await settings.member('101')).toStrictEqual(full);
			await settings.saveMember('101', { enabled: false });
			expect(await settings.member('101')).toStrictEqual({ enabled: false });
		});

		it('ne rend rien quand les six réglages sont vides', async () => {
			const { settings } = await create();
			await settings.saveMember('101', { hour: 7 });

			await settings.saveMember('101', null);
			await settings.saveMember('102', null);
			await settings.saveMember('103', {});

			for (const id of ['101', '102', '103']) {
				expect(await settings.member(id)).toBeUndefined();
			}
		});
	});

	describe('settings.purgeOrphans', () => {
		it('efface les seuls réglages sans compte associé, partis compris', async () => {
			const { accounts, settings, dmFailures } = await create();
			await accounts.link({ discordId: '101', notionId: 'notion-101' });
			await accounts.link({ discordId: '102', notionId: 'notion-102' });
			await accounts.markLeft('102', '2026-01-01');
			for (const id of ['101', '102', '103']) {
				await settings.saveMember(id, { hour: 7 });
			}
			await dmFailures.claimNotice('104');

			expect(await settings.purgeOrphans()).toBe(2);

			expect(await settings.member('101')).toStrictEqual({ hour: 7 });
			expect(await settings.member('102')).toStrictEqual({ hour: 7 });
			expect(await settings.member('103')).toBeUndefined();
			expect(await dmFailures.claimNotice('104')).toBe(true);
		});

		it('ne fait rien sans réglage', async () => {
			const { settings } = await create();

			expect(await settings.purgeOrphans()).toBe(0);
		});
	});

	describe('dmFailures', () => {
		it("accorde la notification une seule fois, jusqu'à l'effacement", async () => {
			const { dmFailures, settings } = await create();

			expect(await dmFailures.claimNotice('101')).toBe(true);
			expect(await dmFailures.claimNotice('101')).toBe(false);
			expect(await settings.member('101')).toBeUndefined();
			await dmFailures.clear('101');
			await dmFailures.clear('999');
			expect(await dmFailures.claimNotice('101')).toBe(true);
		});

		it("garde les réglages du membre quand l'effacement réarme la notification", async () => {
			const { dmFailures, settings } = await create();
			await settings.saveMember('101', { hour: 7 });
			await dmFailures.claimNotice('101');

			await dmFailures.clear('101');

			expect(await settings.member('101')).toStrictEqual({ hour: 7 });
		});

		it("ne l'accorde qu'à un seul de deux appels simultanés", async () => {
			const { dmFailures } = await create();

			const claims = await Promise.all([
				dmFailures.claimNotice('101'),
				dmFailures.claimNotice('101')
			]);

			expect(claims.toSorted()).toStrictEqual([false, true]);
		});

		it('survit à un enregistrement et à un effacement des réglages', async () => {
			const { dmFailures, settings } = await create();
			await settings.saveMember('101', { hour: 7 });
			expect(await dmFailures.claimNotice('101')).toBe(true);

			await settings.saveMember('101', { hour: 8 });
			expect(await dmFailures.claimNotice('101')).toBe(false);
			await settings.saveMember('101', null);
			expect(await dmFailures.claimNotice('101')).toBe(false);
		});
	});
}
