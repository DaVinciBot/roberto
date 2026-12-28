import { describe, expect, it, vi } from 'vitest';
import { DataError, TransientError } from '../../../src/core/errors.js';
import type { Task } from '../../../src/modules/tasks/domain/task.js';
import { BUREAU_ROLE_ID } from '../../support/discord.js';
import { settle, task } from '../../support/memoryStore.js';
import {
	ADA,
	apiError,
	BOB,
	createRemindersHarness,
	timeout
} from '../../support/remindersHarness.js';

/** Les tâches finies sont vues le 28 décembre, au démarrage. */
const done = (id: string, fields: Partial<Task> = {}): Task =>
	task(id, { title: `Secret ${id}`, status: 'Terminée', ...fields });

/** 5 h à Paris. */
const morning = (day: string): string => `${day}T04:00:00Z`;

async function createHarness(tasks: readonly Task[] = []) {
	const h = await createRemindersHarness({ tasks });
	/** Les rôles du serveur : comme discord.js, un rôle inconnu rend `null`. */
	const guildRoles = new Set([BUREAU_ROLE_ID]);
	const failures = new Map<string, Error>();
	const members = h.guild.members;
	const fetch = members.fetch.bind(members);
	Object.assign(h.guild.members, {
		fetch: (options: { user: string; force?: boolean }) => {
			const failure = failures.get(options.user);
			return failure ? Promise.reject(failure) : fetch(options);
		}
	});
	Object.assign(h.guild, {
		roles: {
			fetch: (id: string) => Promise.resolve(guildRoles.has(id) ? { id } : null)
		}
	});
	const job = async (name: string): Promise<void> => {
		await h.module.jobs.find((one) => one.name === name)?.run(h.clock.now);
		await settle();
	};
	const clean = (instant?: string): Promise<void> => {
		if (instant) {
			h.clock.now = new Date(instant);
		}
		return job('menage');
	};
	/** La relecture complète du jour, puis le ménage. */
	const night = async (day: string): Promise<void> => {
		h.clock.now = new Date(morning(day));
		await job('sync');
		await clean();
	};
	const accounts = h.repository.accounts;
	return {
		...h,
		guildRoles,
		failures,
		job,
		clean,
		night,
		markLeft: vi.spyOn(accounts, 'markLeft'),
		purge: vi.spyOn(accounts, 'purgeLeftBefore'),
		statusOf: async (id: string) => (await h.store.get(id))?.status,
		noted: () => h.repository.completions.dueBefore('9999-12-31'),
		linked: async () => (await accounts.list()).map(({ discordId }) => discordId),
		/** Perd le rôle du bureau sans quitter le serveur. */
		demote: (discordId: string) => h.roles.set(discordId, []),
		promote: (discordId: string) => h.roles.set(discordId, [BUREAU_ROLE_ID])
	};
}

describe('archivage', () => {
	it('archive sept jours après la fin vue, pas six', async () => {
		const h = await createHarness([done('t1', { assigneeIds: [ADA.notionId] })]);

		await h.night('2027-01-03');
		await expect(h.statusOf('t1')).resolves.toBe('Terminée');

		await h.night('2027-01-04');
		await expect(h.statusOf('t1')).resolves.toBe('Archivée');
		await expect(h.noted()).resolves.toEqual([]);
		expect(h.entries).toEqual([
			{
				actorId: 'system',
				action: 'task.status',
				target: 't1',
				result: 'success',
				details: { status: 'Archivée' }
			}
		]);
		expect(h.dm(ADA.discordId).messages).toEqual([]);
		expect(h.channel().messages).toEqual([]);
	});

	it("n'écrit rien sur une tâche rouverte dans Notion, et oublie sa fin", async () => {
		const h = await createHarness([done('t1')]);
		h.clock.now = new Date(morning('2027-01-04'));
		await h.job('sync');
		h.store.edit('t1', { status: 'En cours' });

		await h.clean();

		expect(h.store.count('update')).toBe(0);
		await expect(h.noted()).resolves.toEqual([]);
		expect(h.entries).toEqual([]);
	});

	it("n'archive jamais une tâche annulée", async () => {
		const h = await createHarness([done('t1'), task('t2', { status: 'Annulée' })]);
		h.clock.now = new Date(morning('2027-01-04'));
		await h.job('sync');
		h.store.edit('t1', { status: 'Annulée' });

		await h.clean();
		await h.night('2027-03-01');

		expect(h.store.count('update')).toBe(0);
	});

	it("oublie la fin d'une tâche disparue", async () => {
		const h = await createHarness([done('t1')]);
		h.clock.now = new Date(morning('2027-01-04'));
		await h.job('sync');
		h.store.trash('t1');

		await h.clean();

		expect(h.store.count('update')).toBe(0);
		await expect(h.noted()).resolves.toEqual([]);
	});

	it("continue après un échec, puis ne reprend que l'échec, en espaçant", async () => {
		const h = await createHarness([done('t1'), done('t2')]);
		const purge = vi.spyOn(h.repository.reminders, 'purgeBefore');
		h.store.fail('update', new TransientError('Notion en panne'));

		await h.night('2027-01-04');
		await expect(h.statusOf('t1')).resolves.toBe('Terminée');
		await expect(h.statusOf('t2')).resolves.toBe('Archivée');

		await h.clean('2027-01-04T04:01:00Z');
		await expect(h.statusOf('t1')).resolves.toBe('Terminée');

		await h.clean('2027-01-04T04:05:00Z');
		await expect(h.statusOf('t1')).resolves.toBe('Archivée');
		expect(purge).toHaveBeenCalledTimes(1);
		expect(h.purge).toHaveBeenCalledTimes(1);
		expect(h.alert).not.toHaveBeenCalled();
	});

	it('alerte une seule fois par jour sur un échec inattendu', async () => {
		const h = await createHarness([done('t1')]);
		h.store.fail('update', new DataError('refusé par Notion'));
		h.store.fail('update', new DataError('refusé par Notion'));

		await h.night('2027-01-04');
		await h.clean('2027-01-04T04:05:00Z');

		expect(h.store.count('update')).toBe(2);
		expect(h.alert).toHaveBeenCalledTimes(1);
		expect(h.alert.mock.calls[0]).toMatchObject([{ source: 'tasks/menage' }]);
		expect(h.output()).not.toContain('Secret');
	});
});

describe('moment du passage', () => {
	it("attend 4 h, puis la relecture complète du jour, et ne passe qu'une fois", async () => {
		const h = await createHarness([done('t1')]);
		const list = vi.spyOn(h.repository.completions, 'dueBefore');

		await h.clean('2027-01-04T02:00:00Z');
		await h.clean(morning('2027-01-04'));
		expect(list).not.toHaveBeenCalled();

		await h.night('2027-01-04');
		await h.clean('2027-01-04T09:00:00Z');
		expect(h.store.count('update')).toBe(1);
		expect(h.purge).toHaveBeenCalledTimes(1);
	});
});

describe('départs', () => {
	it('note le départ, puis efface le compte et ses réglages 30 jours après', async () => {
		const h = await createHarness();
		const list = vi.spyOn(h.repository.accounts, 'list');
		await h.repository.settings.saveMember(BOB.discordId, { hour: 7 });
		h.demote(BOB.discordId);

		await h.night('2027-01-04');
		expect(h.markLeft).toHaveBeenCalledWith(BOB.discordId, '2027-01-04');

		await h.night('2027-02-02');
		await expect(h.linked()).resolves.toEqual([ADA.discordId, BOB.discordId]);

		await h.night('2027-02-03');
		await expect(h.linked()).resolves.toEqual([ADA.discordId]);
		await expect(h.repository.settings.member(BOB.discordId)).resolves.toBeUndefined();
		// La carte en mémoire est relue après le dernier effacement.
		const order = (calls: number[]) => Math.max(...calls);
		expect(order(list.mock.invocationCallOrder)).toBeGreaterThan(
			order(h.purge.mock.invocationCallOrder)
		);
	});

	it('traite un membre qui a quitté le serveur comme un départ', async () => {
		const h = await createHarness();
		h.roles.delete(BOB.discordId);

		await h.night('2027-01-04');

		expect(h.markLeft).toHaveBeenCalledWith(BOB.discordId, '2027-01-04');
		expect(h.fetches).toContainEqual({ user: BOB.discordId, force: true });
	});

	it('annule le départ quand le rôle revient, avant tout effacement', async () => {
		const h = await createHarness();
		h.demote(BOB.discordId);
		await h.night('2027-01-04');
		h.promote(BOB.discordId);

		await h.night('2027-03-01');
		h.demote(BOB.discordId);
		await h.night('2027-03-02');

		await expect(h.linked()).resolves.toEqual([ADA.discordId, BOB.discordId]);
	});

	it('ne change rien à un compte dont Discord ne dit rien, et ne purge pas', async () => {
		const h = await createHarness();
		h.demote(BOB.discordId);
		await h.night('2027-01-04');
		h.failures.set(BOB.discordId, apiError(0, 500));
		h.markLeft.mockClear();
		h.purge.mockClear();

		await h.night('2027-03-01');

		expect(h.markLeft.mock.calls).toEqual([[ADA.discordId, null]]);
		expect(h.purge).not.toHaveBeenCalled();
		await expect(h.linked()).resolves.toHaveLength(2);

		h.failures.clear();
		await h.clean('2027-03-01T04:05:00Z');
		await expect(h.linked()).resolves.toEqual([ADA.discordId]);
	});

	it("attend de savoir avant de noter un départ quand personne n'est vu présent", async () => {
		const h = await createHarness();
		h.demote(BOB.discordId);
		h.failures.set(ADA.discordId, timeout());

		await h.night('2027-01-04');

		expect(h.markLeft).not.toHaveBeenCalled();
	});

	it.each([
		['tous les comptes paraissent partis', false],
		["le rôle du bureau n'existe plus", true]
	])("quand %s : ne note ni n'efface personne, et alerte une fois", async (_, roleGone) => {
		const h = await createHarness();
		h.demote(ADA.discordId);
		h.demote(BOB.discordId);
		if (roleGone) {
			h.guildRoles.clear();
		}

		await h.night('2027-01-04');
		await h.clean('2027-01-04T06:00:00Z');
		await h.night('2027-03-01');

		expect(h.markLeft).not.toHaveBeenCalled();
		expect(h.purge).not.toHaveBeenCalled();
		await expect(h.linked()).resolves.toHaveLength(2);
		expect(h.alert).toHaveBeenCalledTimes(1);
	});

	it("note le départ d'un compte seul", async () => {
		const h = await createHarness();
		await h.repository.accounts.unlink(ADA.discordId);
		h.demote(BOB.discordId);

		await h.night('2027-01-04');

		expect(h.markLeft).toHaveBeenCalledWith(BOB.discordId, '2027-01-04');
		expect(h.alert).not.toHaveBeenCalled();
	});

	it("ne purge pas quand un retour n'a pas pu être noté", async () => {
		const h = await createHarness();
		h.demote(BOB.discordId);
		await h.night('2027-01-04');
		h.promote(BOB.discordId);
		h.purge.mockClear();
		h.markLeft.mockRejectedValue(new TransientError('base en panne'));

		await h.night('2027-03-01');

		expect(h.purge).not.toHaveBeenCalled();
	});
});

describe('rappels envoyés', () => {
	it('efface ceux de plus de 30 jours', async () => {
		const h = await createHarness();
		const { reminders } = h.repository;
		await reminders.record(ADA.discordId, '2027-01-04', 'dm', 'sent');
		await reminders.record(ADA.discordId, '2027-01-05', 'dm', 'sent');

		await h.night('2027-02-04');

		await expect(reminders.wasSent(ADA.discordId, '2027-01-04', 'dm')).resolves.toBe(false);
		await expect(reminders.wasSent(ADA.discordId, '2027-01-05', 'dm')).resolves.toBe(true);
	});
});

describe('arrêt', () => {
	it('attend la tâche en cours et ne commence plus rien', async () => {
		const h = await createHarness([done('t1'), done('t2')]);
		h.clock.now = new Date(morning('2027-01-04'));
		await h.job('sync');
		const gate = h.store.hold('update');
		const running = h.clean();
		await settle();

		let stopped = false;
		const stop = h.module.stop?.().then(() => (stopped = true));
		await settle();
		expect(stopped).toBe(false);

		gate.release();
		await Promise.all([running, stop]);

		expect(h.store.count('update')).toBe(1);
		expect(h.purge).not.toHaveBeenCalled();
		await h.night('2027-01-05');
		expect(h.store.count('update')).toBe(1);
	});
});
