import { HTTPError } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import type { Alerter } from '../../../src/core/alerter.js';
import { DataError, TransientError } from '../../../src/core/errors.js';
import type { Task } from '../../../src/modules/tasks/domain/task.js';
import { BUREAU_ROLE_ID } from '../../support/discord.js';
import { deferred, settle, task } from '../../support/memoryStore.js';
import {
	ADA,
	apiError,
	BOB,
	createRemindersHarness,
	timeout
} from '../../support/remindersHarness.js';
import { plugWebhook } from '../../support/webhook.js';

/** Les tâches finies sont vues le 28 décembre, au démarrage. */
const done = (id: string, fields: Partial<Task> = {}): Task =>
	task(id, { title: `Secret ${id}`, status: 'Terminée', ...fields });

/** 5 h à Paris. */
const morning = (day: string): string => `${day}T04:00:00Z`;

/** Comme `@discordjs/rest` sur une réponse 5xx. */
const serverError = (): HTTPError =>
	new HTTPError(503, 'Service Unavailable', 'GET', 'https://discord.invalid', {
		files: undefined,
		body: undefined
	});

const CAROL = { discordId: '4003', notionId: 'notion-carol' };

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
	const roleFailures: Error[] = [];
	Object.assign(h.guild, {
		roles: {
			fetch: (id: string) => {
				const failure = roleFailures.shift();
				if (failure) {
					return Promise.reject(failure);
				}
				return Promise.resolve(guildRoles.has(id) ? { id } : null);
			}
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
		roleFailures,
		/** Ce que chaque alerte a reçu. */
		alerts: () =>
			(h.alert.mock.calls as unknown as [Parameters<Alerter['alert']>[0]][]).map(
				([input]) => input
			),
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
		expect(h.alert).toHaveBeenCalledTimes(1);
	});

	it('alerte une seule fois par jour sur un échec inattendu', async () => {
		const h = await createHarness([done('t1')]);
		h.store.fail('update', new DataError('refusé par Notion'));
		h.store.fail('update', new DataError('refusé par Notion'));

		await h.night('2027-01-04');
		await h.clean('2027-01-04T04:05:00Z');

		expect(h.store.count('update')).toBe(2);
		expect(h.alert).toHaveBeenCalledTimes(1);
		const [alert] = h.alerts();
		expect(alert).toMatchObject({ source: 'tasks/menage' });
		expect(h.output()).toContain(`"reference":"${alert?.reference ?? 'absente'}"`);
		expect(h.output()).not.toContain('Secret');
	});
});

describe('moment du passage', () => {
	it("efface ce qui a fait son temps avant d'archiver", async () => {
		const h = await createHarness([done('t1')]);
		const reminders = vi.spyOn(h.repository.reminders, 'purgeBefore');
		h.clock.now = new Date(morning('2027-01-04'));
		await h.job('sync');
		const gate = h.store.hold('update');

		const running = h.clean();
		await settle();

		expect(h.purge).toHaveBeenCalledOnce();
		expect(reminders).toHaveBeenCalledOnce();
		gate.release();
		await running;
	});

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

describe('sans relecture complète de Notion', () => {
	it("efface quand même ; l'archivage attend, sans échec ni pause", async () => {
		const h = await createHarness([done('t1')]);
		const orphans = vi.spyOn(h.repository.settings, 'purgeOrphans');
		const reminders = vi.spyOn(h.repository.reminders, 'purgeBefore');
		h.demote(BOB.discordId);

		await h.clean(morning('2027-01-04'));

		expect(h.markLeft).toHaveBeenCalledWith(BOB.discordId, '2027-01-04');
		expect(h.purge).toHaveBeenCalledOnce();
		expect(orphans).toHaveBeenCalledOnce();
		expect(reminders).toHaveBeenCalledOnce();
		expect(h.store.count('update')).toBe(0);
		expect(h.alert).not.toHaveBeenCalled();
		expect(h.output()).not.toContain('ménage à reprendre');

		// Dès la minute suivante si Notion revient, sans refaire le reste.
		h.clock.now = new Date('2027-01-04T04:01:00Z');
		await h.job('sync');
		await h.clean();
		await expect(h.statusOf('t1')).resolves.toBe('Archivée');
		expect(h.purge).toHaveBeenCalledOnce();
	});

	it('ne commence rien avant 4 h', async () => {
		const h = await createHarness();
		await h.clean('2027-01-04T02:59:00Z');
		expect(h.purge).not.toHaveBeenCalled();
	});
});

describe('pannes du ménage', () => {
	it('une étape muette toute la journée alerte une fois, puis chaque jour', async () => {
		const h = await createHarness();
		const webhook = plugWebhook(h);
		vi.spyOn(h.repository.reminders, 'purgeBefore').mockRejectedValue(
			new TransientError('titre confidentiel', '503')
		);

		for (let hour = 4; hour < 22; hour += 1) {
			await h.clean(`2027-01-04T${String(hour).padStart(2, '0')}:00:00Z`);
		}
		expect(webhook.kinds()).toEqual(['tasks/menage TransientError 503']);

		await h.clean(morning('2027-01-05'));
		expect(webhook.kinds()).toHaveLength(2);
		expect(`${webhook.received().join()}${h.output()}`).not.toContain('confidentiel');
	});

	it('une alerte perdue repart le lendemain', async () => {
		const h = await createHarness();
		const webhook = plugWebhook(h);
		h.guildRoles.clear();
		webhook.answer(500);
		await h.clean(morning('2027-01-04'));
		webhook.answer(204);
		await h.clean('2027-01-04T09:00:00Z');
		expect(webhook.kinds()).toEqual([]);

		await h.clean(morning('2027-01-05'));

		expect(webhook.kinds()).toEqual(['tasks/menage DataError bureau_role_missing']);
	});

	it('dix tâches refusées font une alerte, et dix lignes au journal', async () => {
		const ids = Array.from({ length: 10 }, (_, index) => `t${String(index)}`);
		const h = await createHarness(ids.map((id) => done(id)));
		const webhook = plugWebhook(h);
		ids.forEach(() => {
			h.store.fail('update', new DataError('refus', 'validation_error'));
		});

		await h.night('2027-01-04');

		expect(webhook.kinds()).toEqual(['tasks/menage DataError validation_error']);
		expect(h.output().split('archivage en échec')).toHaveLength(11);
	});

	it('dit combien de comptes sont effacés même si les réglages orphelins restent', async () => {
		const h = await createHarness();
		h.demote(BOB.discordId);
		await h.night('2027-01-04');
		vi.spyOn(h.repository.settings, 'purgeOrphans').mockRejectedValueOnce(
			new TransientError('base en panne')
		);

		await h.night('2027-03-01');

		await expect(h.linked()).resolves.toEqual([ADA.discordId]);
		expect(h.output()).toContain('"removed":1');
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

	it("efface les autres quand Discord ne dit rien d'un compte, puis reprend", async () => {
		const h = await createHarness();
		await h.repository.accounts.link(CAROL);
		h.demote(BOB.discordId);
		h.demote(CAROL.discordId);
		await h.night('2027-01-04');
		h.failures.set(CAROL.discordId, serverError());
		h.markLeft.mockClear();

		await h.night('2027-03-01');

		expect(h.markLeft).not.toHaveBeenCalledWith(CAROL.discordId, expect.anything());
		await expect(h.linked()).resolves.toEqual([ADA.discordId, CAROL.discordId]);
		expect(h.alert).toHaveBeenCalledTimes(1);

		h.failures.clear();
		await h.clean('2027-03-01T04:05:00Z');
		await expect(h.linked()).resolves.toEqual([ADA.discordId]);
	});

	it('traite un compte Discord supprimé comme un départ', async () => {
		const h = await createHarness();
		h.failures.set(BOB.discordId, apiError(10013, 404));

		await h.night('2027-01-04');

		expect(h.markLeft).toHaveBeenCalledWith(BOB.discordId, '2027-01-04');
	});

	it("ne note ni n'efface personne quand le rôle ne se lit pas, puis reprend", async () => {
		const h = await createHarness();
		h.demote(BOB.discordId);
		h.roleFailures.push(serverError());

		await h.night('2027-01-04');

		expect(h.markLeft).not.toHaveBeenCalled();
		expect(h.purge).not.toHaveBeenCalled();
		await h.clean('2027-01-04T04:05:00Z');
		expect(h.markLeft).toHaveBeenCalledWith(BOB.discordId, '2027-01-04');
		expect(h.purge).toHaveBeenCalledOnce();
	});

	it('relit les comptes après un effacement en échec, et le reprend', async () => {
		const h = await createHarness();
		const list = vi.spyOn(h.repository.accounts, 'list');
		const orphans = vi.spyOn(h.repository.settings, 'purgeOrphans');
		h.purge.mockRejectedValueOnce(new TransientError('base en panne'));

		await h.night('2027-01-04');

		expect(list.mock.invocationCallOrder.at(-1)).toBeGreaterThan(
			h.purge.mock.invocationCallOrder[0] ?? Infinity
		);
		await h.clean('2027-01-04T04:05:00Z');
		expect(h.purge).toHaveBeenCalledTimes(2);
		expect(orphans).toHaveBeenCalledOnce();
	});

	it('efface les réglages restés sans compte', async () => {
		const h = await createHarness();
		await h.repository.settings.saveMember('4999', { hour: 7 });
		await h.repository.settings.saveMember(ADA.discordId, { hour: 8 });

		await h.night('2027-01-04');

		await expect(h.repository.settings.member('4999')).resolves.toBeUndefined();
		await expect(h.repository.settings.member(ADA.discordId)).resolves.toEqual({ hour: 8 });
	});

	it("attend de savoir avant de noter un départ quand personne n'est vu présent", async () => {
		const h = await createHarness();
		h.demote(BOB.discordId);
		h.failures.set(ADA.discordId, timeout());

		await h.night('2027-01-04');

		expect(h.markLeft).not.toHaveBeenCalled();
	});

	it.each([
		['tous les comptes paraissent partis', false, 'all_accounts_departed'],
		["le rôle du bureau n'existe plus", true, 'bureau_role_missing']
	])("quand %s : n'efface personne et alerte chaque jour", async (_, roleGone, code) => {
		const h = await createHarness();
		h.demote(ADA.discordId);
		h.demote(BOB.discordId);
		if (roleGone) {
			h.guildRoles.clear();
		}

		await h.night('2027-01-04');
		await h.clean('2027-01-04T06:00:00Z');
		expect(h.alert).toHaveBeenCalledTimes(1);
		await h.night('2027-03-01');

		expect(h.markLeft).not.toHaveBeenCalled();
		expect(h.purge).not.toHaveBeenCalled();
		await expect(h.linked()).resolves.toHaveLength(2);
		const alerts = h.alerts();
		expect(alerts).toHaveLength(2);
		for (const { source, error, reference } of alerts) {
			expect(source).toBe('tasks/menage');
			expect(error).toMatchObject({ name: 'DataError', code });
			expect(h.output()).toContain(`"reference":"${reference}"`);
		}
		expect(alerts[0]?.reference).not.toBe(alerts[1]?.reference);
	});

	it("note le départ d'un compte seul", async () => {
		const h = await createHarness();
		await h.repository.accounts.unlink(ADA.discordId);
		h.demote(BOB.discordId);

		await h.night('2027-01-04');

		expect(h.markLeft).toHaveBeenCalledWith(BOB.discordId, '2027-01-04');
		expect(h.alert).not.toHaveBeenCalled();
	});

	it("épargne le compte dont le retour n'a pas pu être noté, et efface les autres", async () => {
		const h = await createHarness();
		await h.repository.accounts.link(CAROL);
		h.demote(BOB.discordId);
		h.demote(CAROL.discordId);
		await h.night('2027-01-04');
		h.promote(BOB.discordId);
		const real = h.markLeft.getMockImplementation();
		h.markLeft.mockImplementation((discordId, day) =>
			discordId === BOB.discordId
				? Promise.reject(new TransientError('base en panne'))
				: (real?.(discordId, day) ?? Promise.resolve())
		);
		h.purge.mockClear();

		await h.night('2027-03-01');

		await expect(h.linked()).resolves.toEqual([ADA.discordId, BOB.discordId]);
		await h.clean('2027-03-01T04:05:00Z');
		expect(h.purge).toHaveBeenCalledTimes(2);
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
		await h.night('2027-01-05');
		expect(h.store.count('update')).toBe(1);
		expect(h.purge).toHaveBeenCalledOnce();
	});

	it("pendant les départs, finit la lecture en cours et ne commence rien d'autre", async () => {
		const h = await createHarness([done('t1')]);
		h.demote(BOB.discordId);
		h.clock.now = new Date(morning('2027-01-04'));
		await h.job('sync');
		const gate = deferred();
		const fetch = vi.fn(h.guild.members.fetch.bind(h.guild.members));
		Object.assign(h.guild.members, {
			fetch: async (options: { user: string }) => {
				await gate.promise;
				return fetch(options);
			}
		});
		const running = h.clean();
		await settle();

		let stopped = false;
		const stop = h.module.stop?.().then(() => (stopped = true));
		await settle();
		expect(stopped).toBe(false);

		gate.release();
		await Promise.all([running, stop]);

		expect(fetch).toHaveBeenCalledOnce();
		expect(h.markLeft).not.toHaveBeenCalled();
		expect(h.purge).not.toHaveBeenCalled();
		expect(h.store.count('update')).toBe(0);
	});
});
