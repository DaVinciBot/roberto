/*
 * Toute panne arrive dans le salon des alertes dès le premier échec, une fois par sorte. Les
 * alertes sont comptées après le vrai alerteur.
 */

import { describe, expect, it, vi } from 'vitest';
import { DataError, TransientError } from '../../../src/core/errors.js';
import type { Task } from '../../../src/modules/tasks/domain/task.js';
import { createBoardsHarness, OTHER_POLE, POLE } from '../../support/boards.js';
import { createConsultHarness } from '../../support/consultHarness.js';
import { ACTOR, last, shownModal } from '../../support/createHarness.js';
import { settle, task } from '../../support/memoryStore.js';
import {
	ADA,
	adaTask,
	apiError,
	BOB,
	CHANNEL,
	createRemindersHarness,
	timeout,
	type RemindersOptions
} from '../../support/remindersHarness.js';
import { plugWebhook } from '../../support/webhook.js';

const NINE = '2026-12-28T08:00:00Z';
const down = () => new TransientError('titre confidentiel', '503');
const refused = () => new DataError('titre confidentiel', '42501');
const later = (h: { clock: { now: Date } }, minutes: number) => {
	h.clock.now = new Date(h.clock.now.getTime() + minutes * 60_000);
};

describe('rappels', () => {
	async function harness(options: RemindersOptions = {}) {
		const h = await createRemindersHarness({
			tasks: [adaTask('a'), adaTask('b', { assigneeIds: [BOB.notionId] })],
			...options
		});
		return { ...h, webhook: plugWebhook(h) };
	}

	it('une base muette pendant 10 heures donne une alerte, et une autre à la panne suivante', async () => {
		const h = await harness();
		const { bureau } = h.repository.settings;
		h.repository.settings.bureau = () => Promise.reject(down());
		await h.tickAt(NINE);
		await h.minutes(600);
		expect(h.webhook.kinds()).toEqual(['tasks/envoi-rappels TransientError 503']);

		h.repository.settings.bureau = bureau;
		await h.minutes(1);
		h.repository.settings.bureau = () => Promise.reject(down());
		await h.minutes(2);

		expect(h.webhook.kinds()).toHaveLength(2);
	});

	it("ne se réarme pas parce qu'une autre personne est servie, ni pendant une attente", async () => {
		const h = await harness();
		for (let index = 0; index < 50; index += 1) {
			h.dm().fail(apiError(50035, 400));
		}

		await h.tickAt(NINE);
		await h.minutes(180);

		expect(h.dm(BOB.discordId).messages).toHaveLength(1);
		expect(h.webhook.kinds()).toEqual(['tasks/envoi-rappels DiscordAPIError[50035] 50035']);
	});

	it("se réarme quand la lecture d'une personne remarche, même sans rien à lui envoyer", async () => {
		const h = await harness({ tasks: [] });
		const { member } = h.repository.settings;
		const failing = () => Promise.reject(down());
		h.repository.settings.member = failing;
		await h.tickAt('2026-12-28T06:00:00Z');
		h.repository.settings.member = member;
		await h.minutes(20);
		await h.command('rappels', { heure: 10 }, { subcommand: 'moi' });
		h.repository.settings.member = failing;
		await h.minutes(1);

		expect(h.webhook.kinds()).toEqual([
			'tasks/envoi-rappels TransientError 503',
			'tasks/envoi-rappels TransientError 503'
		]);
	});

	it('un rappel abandonné alerte toujours, avec leur nombre et sans personne', async () => {
		const h = await harness();
		for (let index = 0; index < 2; index += 1) {
			h.dm().fail(timeout());
			h.dm(BOB.discordId).fail(timeout());
		}
		// Bob est abandonné quelques minutes après Ada, dans la même fenêtre d'alerte.
		h.dm(BOB.discordId).opening.fail(apiError(50013));
		h.dm(BOB.discordId).opening.fail(apiError(50013));

		await h.tickAt(NINE);
		await h.minutes(12);

		expect(h.webhook.kinds()).toEqual([
			'tasks/envoi-rappels AbortError',
			'tasks/envoi-rappels DiscordAPIError[50013] 50013',
			'tasks/envoi-rappels DataError reminder_abandoned:1',
			'tasks/envoi-rappels DataError reminder_abandoned:2'
		]);
		expect(h.webhook.received().join()).not.toMatch(/4001|4002|Titre/);
	});

	it('plusieurs abandons du même passage font une seule alerte', async () => {
		const h = await harness();
		for (const id of [ADA.discordId, BOB.discordId]) {
			h.dm(id).fail(timeout());
			h.dm(id).fail(timeout());
		}

		await h.tickAt(NINE);
		await h.minutes(10);

		expect(h.webhook.kinds()).toEqual([
			'tasks/envoi-rappels AbortError',
			'tasks/envoi-rappels DataError reminder_abandoned:2'
		]);
	});

	it('une alerte perdue repart le lendemain', async () => {
		const h = await harness();
		h.webhook.answer(500);
		h.repository.settings.bureau = () => Promise.reject(refused());
		await h.tickAt(NINE);
		h.webhook.answer(204);
		await h.minutes(30);
		expect(h.webhook.kinds()).toEqual([]);

		await h.tickAt('2026-12-29T08:00:00Z');

		expect(h.webhook.kinds()).toEqual(['tasks/envoi-rappels DataError 42501']);
	});

	it('une page que Notion ne donne pas est signalée quand elle retient un rappel', async () => {
		const h = await harness();
		h.store.get = () => Promise.reject(down());

		await h.tickAt(NINE);
		await h.minutes(30);

		expect(h.webhook.kinds()).toEqual(['tasks/envoi-rappels TransientError 503']);
	});

	it('des messages privés fermés ne sont pas une panne, leur signalement raté si', async () => {
		const poleIds = ['pole-tresorerie'];
		const h = await harness({ tasks: [adaTask('a', { poleIds })], board: true });
		h.dm().fail(apiError(50007));
		await h.tickAt(NINE);
		expect(h.channel().messages).toHaveLength(1);
		expect(h.webhook.kinds()).toEqual([]);

		h.dm().fail(apiError(50007));
		h.repository.dmFailures.claimNotice = () => Promise.reject(down());
		h.store.edit('a', { due: { start: '2026-12-29' } });
		await h.module.jobs.find(({ name }) => name === 'sync')?.run(h.clock.now);
		await h.tickAt('2026-12-29T08:00:00Z');

		expect(h.webhook.kinds()).toEqual(['tasks/envoi-rappels TransientError 503']);
		expect(h.box(CHANNEL).messages).toHaveLength(1);
	});

	it("ne masque ni la commande /rappels ni un avis d'assignation", async () => {
		const h = await harness();
		h.repository.settings.bureau = () => Promise.reject(down());
		await h.tickAt(NINE);
		await h.command('rappels', {}, { subcommand: 'bureau' });
		await h.command('tache', { titre: 'T', assigne: BOB.discordId });

		expect(h.webhook.kinds()).toEqual([
			'tasks/envoi-rappels TransientError 503',
			'tasks/rappels TransientError 503',
			'tasks/avis TransientError 503'
		]);
	});

	it('un avis parti, mais dont une étape a échoué, ne clôt pas la panne', async () => {
		const h = await harness();
		h.clock.now = new Date(NINE);
		const { clear } = h.repository.dmFailures;
		const assign = async () => {
			await h.command('tache', { titre: 'T', assigne: BOB.discordId });
			await settle();
			later(h, 20);
		};
		h.repository.dmFailures.clear = () => Promise.reject(refused());
		await assign();
		await assign();
		await assign();
		expect(h.dm(BOB.discordId).messages).toHaveLength(3);
		expect(h.webhook.kinds()).toEqual(['tasks/avis DataError 42501']);

		h.repository.dmFailures.clear = clear;
		await assign();
		h.repository.dmFailures.clear = () => Promise.reject(refused());
		await assign();
		expect(h.webhook.kinds()).toHaveLength(2);
	});

	it("n'attend pas l'alerte pour servir les autres", async () => {
		const h = await harness();
		h.dm().fail(apiError(50013));
		h.alert.mockImplementation(() => new Promise(() => undefined));

		await h.tickAt(NINE);

		expect(h.dm(BOB.discordId).messages).toHaveLength(1);
	});
});

describe('tableaux', () => {
	async function installed() {
		const h = createBoardsHarness({
			tasks: [
				task('a', { title: 'Relancer', poleIds: [POLE.id] }),
				task('b', { title: 'Fête', poleIds: [OTHER_POLE.id] })
			]
		});
		await h.start();
		const channels = [h.add('5001'), h.add('5002')] as const;
		await h.run('installer', { channel: channels[0] });
		await h.run('installer', { channel: channels[1], pole: OTHER_POLE.id });
		await h.job('tableaux');
		const rename = (title: string) => {
			h.store.edit('a', { title: `${title} a` });
			h.store.edit('b', { title: `${title} b` });
			return h.sync();
		};
		return { ...h, channels, rename, webhook: plugWebhook(h) };
	}

	it.each([50035, 0])(
		'un refus (%i) pour deux tableaux donne une alerte, réarmée quand tous remarchent',
		async (code) => {
			const h = await installed();
			for (const channel of h.channels) {
				channel.fail(code);
			}
			await h.rename('SECRET');
			expect(h.webhook.kinds()).toEqual([
				`tasks/publication DiscordAPIError[${String(code)}] ${String(code)}`
			]);
			expect(h.webhook.received().join()).not.toContain('SECRET');

			later(h, 20);
			h.channels[1].fail(code);
			await h.job('tableaux');
			later(h, 20);
			h.channels[1].fail(code);
			await h.job('tableaux');
			// L'un des deux ne remarche toujours pas.
			expect(h.webhook.kinds()).toHaveLength(1);

			later(h, 20);
			await h.job('tableaux');
			h.channels[0].fail(code);
			await h.rename('Suite');
			expect(h.webhook.kinds()).toHaveLength(2);
		}
	);

	it('une relecture des tableaux qui échoue après une installation est signalée', async () => {
		const h = await installed();
		vi.spyOn(h.repository.boards, 'save').mockRejectedValueOnce(down());
		vi.spyOn(h.repository.boards, 'list').mockRejectedValue(refused());
		await h.run('installer', { channel: h.add('5003') });
		await h.job('tableaux');
		await h.job('tableaux');

		expect(h.webhook.kinds()).toEqual([
			'tasks/publication DataError 42501',
			'tasks/tableau TransientError 503'
		]);
	});

	it("un retrait que la base refuse est signalé, et n'arrête rien", async () => {
		const h = await installed();
		h.channels[0].fail(10003);
		vi.spyOn(h.repository.boards, 'remove').mockRejectedValueOnce(refused());

		await h.rename('Suite');

		expect(h.webhook.kinds()).toEqual(['tasks/publication DataError 42501']);
	});

	it('un ancien message qui reste est signalé', async () => {
		const h = await installed();
		h.channels[0].fail(50001);

		await h.run('installer', { channel: h.add('5003') });

		expect(h.webhook.kinds()).toEqual(['tasks/publication DiscordAPIError[50001] 50001']);
	});
});

describe('lecture de Notion', () => {
	it('une alerte perdue repart le lendemain, dans la même panne', async () => {
		const h = createBoardsHarness();
		await h.start();
		const webhook = plugWebhook(h);
		vi.spyOn(h.store, 'listChangedSince').mockRejectedValue(down());
		vi.spyOn(h.store, 'listAll').mockRejectedValue(down());
		webhook.answer(500);
		await h.job('sync');
		webhook.answer(204);
		later(h, 30);
		await h.job('sync');
		expect(webhook.kinds()).toEqual([]);

		later(h, 24 * 60);
		await h.job('sync');
		await h.job('sync');

		expect(webhook.kinds()).toEqual(['tasks/lecture TransientError 503']);
	});
});

describe('base des tâches finies, comptes et relectures', () => {
	const done = (id: string): Task => task(id, { status: 'Terminée' });

	it('des dates de fin refusées donnent une alerte, réarmée une fois écrites', async () => {
		const h = createBoardsHarness({ tasks: [done('a'), done('b')] });
		const webhook = plugWebhook(h);
		const seen = vi.spyOn(h.repository.completions, 'seen').mockRejectedValue(refused());
		await h.start();
		for (let minute = 0; minute < 60; minute += 1) {
			await h.sync();
		}
		expect(webhook.kinds()).toEqual(['tasks/fins DataError 42501']);

		seen.mockRestore();
		await h.sync();
		vi.spyOn(h.repository.completions, 'seen').mockRejectedValue(refused());
		h.store.edit('c', { status: 'Terminée' });
		await h.sync();
		expect(webhook.kinds()).toHaveLength(2);
	});

	it('une carte des comptes non relue est journalisée et signalée', async () => {
		const h = createBoardsHarness();
		await h.start();
		const webhook = plugWebhook(h);
		vi.spyOn(h.repository.accounts, 'link').mockResolvedValueOnce('alreadyLinked');
		h.store.directory.members.push({ id: 'notion-ada', name: 'Ada' });
		await h.job('sync');
		h.clock.now = new Date('2026-12-29T04:00:00Z');
		await h.job('sync');
		vi.spyOn(h.repository.accounts, 'list').mockRejectedValueOnce(down());

		await h.compte('associer', 'notion-ada');

		expect(webhook.kinds()).toEqual(['tasks/associations TransientError 503']);
		expect(h.output()).toContain('comptes non relus');
	});

	it("une erreur de programmation pendant une relecture n'est plus cachée", async () => {
		const h = await createConsultHarness({ tasks: [task('a', { title: 'SECRET' })] });
		const webhook = plugWebhook(h);
		const { get } = h.store;
		let reads = 0;
		h.store.get = (id) => {
			reads += 1;
			return reads === 1 ? get(id) : Promise.reject(new TypeError('titre confidentiel'));
		};
		const gate = h.store.hold('update');
		const clicked = h.click('tasks:status:a:Terminée');
		await settle();
		// Une lecture change la tâche pendant l'écriture : la réponse est relue.
		h.store.edit('a', { title: 'SECRET bis' });
		await h.sync();
		gate.release();
		await clicked;

		expect(h.entries.at(-1)).toMatchObject({ action: 'task.status', result: 'success' });
		expect(webhook.kinds()).toEqual(['tasks/relecture TypeError']);
	});
});

describe('Notion muet pendant une action', () => {
	async function harness() {
		const h = await createConsultHarness({ tasks: [task('a', { title: 'SECRET' })] });
		return { ...h, webhook: plugWebhook(h) };
	}
	type Harness = Awaited<ReturnType<typeof harness>>;

	const edit = async (h: Harness) => {
		const modal = shownModal(await h.click('tasks:modify:a'));
		return h.submit(modal, { title: `SECRET ${String(h.clock.now.getTime())}` });
	};

	it.each<[string, 'create' | 'update', (h: Harness) => Promise<unknown>]>([
		['create', 'create', (h) => h.slash({ titre: 'SECRET' })],
		['edit', 'update', edit],
		['status', 'update', (h) => h.click('tasks:status:a:Terminée')]
	])('%s : chaque échec alerte, au plus toutes les 15 minutes', async (source, method, act) => {
		const h = await harness();
		const kind = `tasks/${source} TransientError 503`;
		for (let index = 0; index < 2; index += 1) {
			h.store.fail(method, down());
			await act(h);
			later(h, 5);
		}
		expect(h.webhook.kinds()).toEqual([kind]);

		// Rien n'a réussi entre-temps : ce nouvel échec se voit quand même.
		later(h, 20);
		h.store.fail(method, down());
		await act(h);

		expect(h.webhook.kinds()).toEqual([kind, kind]);
		// Chaque échec est au journal, avec la personne.
		expect(h.output().split(`"userId":"${ACTOR}"`).length - 1).toBeGreaterThanOrEqual(3);
		expect(`${h.webhook.received().join()}${h.output()}`).not.toMatch(/SECRET|confidentiel/);
	});

	it('une description que Notion ne donne pas est signalée, la fiche se montre', async () => {
		const h = await harness();
		h.store.fail('getDescription', down());

		const fake = await h.click('tasks:card:a');

		expect(last(fake).embeds[0]?.description).toContain('Description indisponible');
		expect(h.webhook.kinds()).toEqual(['tasks/fiche TransientError 503']);
	});

	it("répond sans attendre l'alerte", async () => {
		const h = await harness();
		h.alert.mockImplementation(() => new Promise(() => undefined));
		h.store.fail('create', down());

		expect(last(await h.slash({ titre: 'T' })).content).toContain('Notion ne répond pas');
	});
});
