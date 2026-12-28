import { describe, expect, it } from 'vitest';
import { DataError, TransientError } from '../../../src/core/errors.js';
import { settle } from '../../support/memoryStore.js';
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

/** 9 h à Paris le lundi 28 décembre 2026. */
const NINE = '2026-12-28T08:00:00Z';
const TODAY = '2026-12-28';
const bobTask = (id: string) => adaTask(id, { assigneeIds: [BOB.notionId] });

const harness = (options: RemindersOptions = {}) =>
	createRemindersHarness({ tasks: [adaTask('a')], ...options });

const sentToday = (
	h: Awaited<ReturnType<typeof harness>>,
	destination = 'dm',
	discordId = ADA.discordId
) => h.repository.reminders.wasSent(discordId, TODAY, destination);

describe('envoi des rappels', () => {
	it("n'envoie rien tant que le bureau n'a pas activé les rappels", async () => {
		const h = await harness({ bureau: null });

		await h.tickAt(NINE);
		await h.command('tache', { titre: 'Confiée', assigne: BOB.discordId });

		expect(h.dm().messages).toEqual([]);
		expect(h.dm(BOB.discordId).messages).toEqual([]);
		expect(h.store.count('get')).toBe(0);
	});

	it('envoie à 9 h, une fois par jour et par destination, même après un redémarrage', async () => {
		const h = await harness();

		await h.tick();
		expect(h.dm().messages).toEqual([]);

		await h.minutes(3);
		await h.restart();
		await h.minutes(2);

		expect(h.dm().messages).toHaveLength(1);
		const [message] = h.dm().messages;
		expect(message?.text).toContain('Tes rappels');
		expect(message?.text).toContain('[Titre a](https://notion.invalid/a) · aujourd');
		await expect(sentToday(h)).resolves.toBe(true);
	});

	it('envoie un nouveau message le lendemain', async () => {
		const h = await harness({ tasks: [adaTask('a', { due: { start: '2026-12-29' } })] });

		await h.tickAt(NINE);
		await h.tickAt('2026-12-29T08:00:00Z');

		expect(h.dm().messages.map(({ text }) => text.split('· ')[1])).toEqual([
			'demain',
			"aujourd'hui"
		]);
		expect(h.dm().messages[0]?.nonce).not.toBe(h.dm().messages[1]?.nonce);
	});

	it("rattrape l'envoi du jour après une panne, pas celui de la veille", async () => {
		const h = await harness({ at: '2026-12-29T20:00:00Z' });

		await h.tickAt('2026-12-29T20:01:00Z');
		expect(h.dm().messages).toEqual([]);

		const late = await harness({ at: '2026-12-28T20:00:00Z' });
		await late.minutes(1);
		expect(late.dm().messages).toHaveLength(1);
	});

	it("suit l'heure de Paris à travers le changement d'heure", async () => {
		const tasks = [adaTask('a', { due: { start: '2027-03-28' } })];
		const h = await harness({ tasks, at: '2027-03-28T06:00:00Z' });

		await h.tickAt('2027-03-28T06:59:00Z');
		expect(h.dm().messages).toEqual([]);
		await h.tickAt('2027-03-28T07:00:00Z');

		expect(h.dm().messages).toHaveLength(1);
	});

	it("suit l'heure et la coupure personnelles", async () => {
		const h = await harness({ tasks: [adaTask('a'), bobTask('b')] });
		await h.repository.settings.saveMember(ADA.discordId, { hour: 18 });
		await h.repository.settings.saveMember(BOB.discordId, { enabled: false });

		await h.tickAt(NINE);
		expect(h.dm().messages).toEqual([]);
		await h.tickAt('2026-12-28T17:00:00Z');

		expect(h.dm().messages).toHaveLength(1);
		expect(h.dm(BOB.discordId).messages).toEqual([]);
	});

	it('vérifie dans Notion que la tâche existe et est encore ouverte', async () => {
		const tasks = ['ouverte', 'finie', 'jetee', 'reprise', 'repoussee'].map((id) => adaTask(id));
		const h = await harness({ tasks });
		h.store.edit('finie', { status: 'Terminée' });
		h.store.trash('jetee');
		h.store.edit('reprise', { assigneeIds: [BOB.notionId] });
		h.store.edit('repoussee', { due: { start: '2027-02-01' } });

		await h.tickAt(NINE);

		const text = h.dm().messages[0]?.text ?? '';
		expect(text).toContain('Titre ouverte');
		expect(text).not.toMatch(/finie|jetee|reprise|repoussee|autre/);
	});

	it("n'envoie rien à une personne qui n'a plus le rôle bureau", async () => {
		const h = await harness({ tasks: [adaTask('a'), bobTask('b')] });
		// Le cache la montre encore au bureau : seule une lecture forcée le voit.
		h.remember(ADA.discordId);
		h.roles.set(ADA.discordId, []);
		h.roles.delete(BOB.discordId);

		await h.tickAt(NINE);
		await h.minutes(3);

		expect(h.dm().messages).toEqual([]);
		expect(h.dm(BOB.discordId).messages).toEqual([]);
		expect(h.fetches.every(({ force }) => force === true)).toBe(true);
		// Pas de relecture à chaque minute pour autant.
		expect(h.fetches).toHaveLength(2);
		expect(h.alert).not.toHaveBeenCalled();
	});

	it('ne mentionne dans un salon que la personne concernée', async () => {
		const poleIds = ['pole-tresorerie'];
		const tasks = [
			adaTask('a', { poleIds, title: '<@999> @everyone' }),
			adaTask('b', { poleIds, assigneeIds: [BOB.notionId] })
		];
		const h = await harness({ tasks, board: true, bureau: { destination: 'channel' } });

		await h.tickAt(NINE);

		const { messages } = h.channel();
		expect(messages.map(({ content }) => content)).toEqual([
			`<@${ADA.discordId}>, tes rappels :`,
			`<@${BOB.discordId}>, tes rappels :`
		]);
		expect(messages.map(({ allowedMentions }) => allowedMentions)).toEqual([
			{ users: [ADA.discordId] },
			{ users: [BOB.discordId] }
		]);
		expect(messages[0]?.text).toContain('\\<@999\\> @everyone');
		// Le salon peut être lu hors du bureau : pas de lien vers Notion, comme le tableau.
		expect(messages[0]?.text).not.toContain('notion.invalid');
		expect(h.dm().messages).toEqual([]);
		await expect(sentToday(h, `channel:${CHANNEL}`)).resolves.toBe(true);
	});

	it('envoie aux deux endroits, et en message privé sans tableau', async () => {
		const tasks = [adaTask('a', { poleIds: ['pole-tresorerie'] }), adaTask('b')];
		const h = await harness({ tasks, board: true, bureau: { destination: 'both' } });

		await h.tickAt(NINE);

		expect(h.dm().messages[0]?.text).toMatch(/Titre a[\s\S]*Titre b/);
		expect(h.channel().messages[0]?.text).toContain('Titre a');
		expect(h.channel().messages[0]?.text).not.toContain('Titre b');
	});

	it('regroupe 40 tâches en un message, avec le nombre restant', async () => {
		const long = `https://notion.invalid/${'x'.repeat(150)}`;
		const tasks = Array.from({ length: 40 }, (_, index) =>
			adaTask(`t${String(index).padStart(2, '0')}`, { url: long, title: '*'.repeat(200) })
		);
		const h = await harness({ tasks });

		await h.tickAt(NINE);

		const [message] = h.dm().messages;
		const shown = message?.text.split('\n').filter((line) => line.startsWith('• ')) ?? [];
		expect(shown.length).toBeGreaterThan(5);
		expect(shown.length).toBeLessThanOrEqual(20);
		expect(message?.text).toContain(`et ${String(40 - shown.length)} autres`);
		expect(message?.text).toContain('`/taches`');
		expect(h.dm().messages).toHaveLength(1);
		// Vingt au plus sont relues dans Notion.
		expect(h.store.count('get')).toBe(20);
	});

	it('montre 20 lignes au plus', async () => {
		const tasks = Array.from({ length: 23 }, (_, index) => adaTask(`t${String(index)}`));
		const h = await harness({ tasks });

		await h.tickAt(NINE);

		expect(h.dm().messages[0]?.text.match(/^• /gm)).toHaveLength(20);
		expect(h.dm().messages[0]?.text).toContain('et 3 autres');
	});
});

describe('messages privés fermés', () => {
	const closed = () => apiError(50007);
	const tasks = [
		adaTask('a', { poleIds: ['pole-tresorerie'], title: 'Secret', due: { start: '2026-12-01' } }),
		adaTask('b', { poleIds: ['pole-tresorerie'], due: { start: '2026-12-29' } })
	];

	it('le signale une seule fois, sans titre, puis à nouveau après un envoi réussi', async () => {
		const h = await harness({ tasks, board: true });
		h.dm().fail(closed());
		await h.tickAt(NINE);
		await h.minutes(20);

		expect(h.dm().attempts).toHaveLength(1);
		expect(h.channel().messages).toHaveLength(1);
		const [notice] = h.channel().messages;
		expect(notice?.content).toContain(`<@${ADA.discordId}>`);
		expect(notice?.allowedMentions).toEqual({ users: [ADA.discordId] });
		expect(notice?.text).not.toMatch(/Secret|Titre/);

		h.dm().fail(closed());
		await h.tickAt('2026-12-29T08:00:00Z');
		expect(h.channel().messages).toHaveLength(1);

		// Lundi suivant : le message passe, puis les messages privés se referment.
		await h.tickAt('2027-01-04T08:00:00Z');
		expect(h.dm().messages).toHaveLength(1);
		h.dm().fail(closed());
		await h.tickAt('2027-01-11T08:00:00Z');

		expect(h.channel().messages).toHaveLength(2);
		expect(h.alert).not.toHaveBeenCalled();
	});

	it('sans tableau, ne fait que le journaliser, sans nom', async () => {
		const h = await harness();
		h.dm().fail(closed());

		await h.tickAt(NINE);
		await h.minutes(5);

		expect(h.dm().attempts).toHaveLength(1);
		expect(h.output()).toContain('messages privés fermés');
		expect(h.output()).not.toContain(ADA.discordId);
		// Rien n'est pris : un tableau installé plus tard permettra de le signaler.
		await expect(h.repository.dmFailures.claimNotice(ADA.discordId)).resolves.toBe(true);
	});
});

describe('échecs', () => {
	const two = [adaTask('a'), bobTask('b')];

	it('continue avec les autres personnes si un envoi échoue', async () => {
		const h = await harness({ tasks: two });
		h.dm().fail(apiError(50013));

		await h.tickAt(NINE);

		expect(h.dm(BOB.discordId).messages).toHaveLength(1);
		await expect(sentToday(h)).resolves.toBe(false);
	});

	it('réessaie un refus en espaçant les essais, avec le même nonce', async () => {
		const h = await harness();
		h.dm().fail(apiError(50013));
		h.dm().fail(apiError(50013));
		h.dm().fail(apiError(50013));

		await h.tickAt(NINE);
		await h.minutes(1);
		expect(h.dm().attempts).toHaveLength(2);
		await h.minutes(1);
		expect(h.dm().attempts).toHaveLength(2);
		await h.minutes(1);
		expect(h.dm().attempts).toHaveLength(3);
		await h.minutes(4);

		expect(h.dm().messages).toHaveLength(1);
		expect(new Set(h.dm().attempts).size).toBe(1);
		expect(h.dm().attempts[0]?.length).toBeLessThanOrEqual(25);
	});

	it('alerte une seule fois par panne pour une erreur inattendue, sans contenu', async () => {
		const h = await harness({ tasks: two });
		for (const id of [ADA.discordId, BOB.discordId]) {
			h.dm(id).fail(apiError(50013));
			h.dm(id).fail(apiError(50013));
		}

		await h.tickAt(NINE);
		await h.minutes(10);

		expect(h.alert).toHaveBeenCalledTimes(1);
		expect(h.alert.mock.calls[0]).toMatchObject([{ source: 'tasks/rappels' }]);
		expect(h.output()).not.toContain('Titre');

		h.dm().fail(apiError(50013));
		await h.tickAt('2027-01-04T08:00:00Z');
		expect(h.alert).toHaveBeenCalledTimes(2);
	});

	it("n'alerte qu'une fois quand la lecture d'une personne échoue à répétition", async () => {
		const h = await harness();
		h.repository.settings.member = () => Promise.reject(new DataError('refus'));

		await h.tickAt(NINE);
		await h.minutes(20);

		expect(h.alert).toHaveBeenCalledTimes(1);
	});

	it('ne relit pas chaque minute une page mise à la corbeille', async () => {
		const h = await harness();
		h.store.trash('a');

		await h.tickAt(NINE);
		await h.minutes(5);

		expect(h.store.count('get')).toBe(1);
		expect(h.dm().messages).toEqual([]);
	});

	it("n'alerte pas pour une panne passagère", async () => {
		const h = await harness();
		h.dm().fail(apiError(0, 503));
		await h.tickAt(NINE);
		await h.minutes(1);

		expect(h.alert).not.toHaveBeenCalled();
		expect(h.dm().messages).toHaveLength(1);
	});

	it('alerte une seule fois quand les réglages du bureau ne se lisent pas', async () => {
		const h = await harness();
		h.repository.settings.bureau = () => Promise.reject(new DataError('refus'));

		await h.tickAt(NINE);
		await h.minutes(3);

		expect(h.alert).toHaveBeenCalledTimes(1);
	});

	it('attend Notion, puis envoie après 2 heures en datant les données', async () => {
		const h = await harness();
		const down = () => {
			h.store.fail('get', new TransientError('Notion indisponible'));
		};
		down();
		await h.tickAt(NINE);
		down();
		await h.minutes(1);
		expect(h.store.count('get')).toBe(2);
		down();
		await h.tickAt('2026-12-28T09:59:00Z');
		expect(h.dm().messages).toEqual([]);

		down();
		await h.tickAt('2026-12-28T10:00:00Z');

		expect(h.dm().messages).toHaveLength(1);
		// La dernière lecture réussie : le démarrage, à 8 h 59.
		expect(h.dm().messages[0]?.text).toContain('ces données datent de 08:59');
		expect(h.alert).not.toHaveBeenCalled();
	});

	it('reprend les 2 heures de patience chaque jour', async () => {
		const h = await harness({ tasks: [adaTask('a', { due: { start: '2026-12-29' } })] });
		const down = () => {
			h.store.fail('get', new TransientError('Notion indisponible'));
		};
		down();
		await h.tickAt(NINE);

		down();
		await h.tickAt('2026-12-29T08:00:00Z');

		expect(h.dm().messages).toEqual([]);
	});

	it('envoie des données vérifiées dès que Notion revient', async () => {
		const h = await harness();
		h.store.fail('get', new TransientError('Notion indisponible'));
		await h.tickAt(NINE);
		await h.minutes(1);

		expect(h.dm().messages).toHaveLength(1);
		expect(h.dm().messages[0]?.text).not.toContain('datent');
	});
});

describe('jamais deux fois', () => {
	it("note l'envoi avant de l'envoyer : un arrêt brutal ne le double pas", async () => {
		const h = await harness();
		const held = h.dm().hold();
		h.clock.now = new Date(NINE);
		void h.tick();
		await settle();
		// L'envoi est en cours, la base le sait déjà.
		await expect(sentToday(h)).resolves.toBe(true);

		await h.restart();
		held.release();
		await h.minutes(30);

		expect(h.dm().messages).toHaveLength(1);
		expect(h.dm().attempts).toHaveLength(1);
	});

	it("n'envoie rien tant que la base ne peut pas noter l'envoi", async () => {
		const h = await harness();
		const record = h.repository.reminders.record.bind(h.repository.reminders);
		h.repository.reminders.record = () => Promise.reject(new TransientError('base'));
		await h.tickAt(NINE);
		expect(h.dm().attempts).toEqual([]);

		h.repository.reminders.record = record;
		await h.minutes(1);

		expect(h.dm().messages).toHaveLength(1);
		expect(h.alert).not.toHaveBeenCalled();
	});

	it("réessaie un envoi refusé même si la base ne note pas l'échec", async () => {
		const h = await harness();
		const record = h.repository.reminders.record.bind(h.repository.reminders);
		h.repository.reminders.record = (...args) =>
			args[3] === 'failed' ? Promise.reject(new TransientError('base')) : record(...args);
		h.dm().fail(apiError(50013));

		await h.tickAt(NINE);
		await h.minutes(1);

		expect(h.dm().messages).toHaveLength(1);
	});

	it('après une réponse perdue, renvoie avec le même nonce : un seul message', async () => {
		const h = await harness();
		h.dm().fail(timeout(), true);

		await h.tickAt(NINE);
		await h.minutes(10);

		expect(h.dm().attempts).toHaveLength(2);
		expect(h.dm().messages).toHaveLength(1);
	});

	it('abandonne un envoi incertain avant la fin de la fenêtre du nonce', async () => {
		const h = await harness();
		for (let index = 0; index < 10; index += 1) {
			h.dm().fail(timeout());
		}

		await h.tickAt(NINE);
		await h.minutes(30);

		expect(h.dm().attempts).toHaveLength(3);
		await expect(sentToday(h)).resolves.toBe(true);
	});

	it("n'essaie plus un envoi incertain trop ancien", async () => {
		const h = await harness();
		h.dm().fail(timeout(), true);
		await h.tickAt(NINE);

		await h.tickAt('2026-12-28T08:10:00Z');

		expect(h.dm().attempts).toHaveLength(1);
	});
});

describe('arrêt', () => {
	it("attend l'envoi en cours, puis n'envoie plus rien", async () => {
		const h = await harness({ tasks: [adaTask('a'), bobTask('b')] });
		const held = h.dm().hold();
		h.clock.now = new Date(NINE);
		void h.tick();
		await settle();

		let stopped = false;
		const stop = h.module.stop?.().then(() => {
			stopped = true;
		});
		await settle();
		expect(stopped).toBe(false);
		held.release();
		await stop;

		await h.minutes(1);
		await h.command('tache', { titre: 'Confiée', assigne: BOB.discordId });

		expect(h.dm().messages).toHaveLength(1);
		expect(h.dm(BOB.discordId).messages).toEqual([]);
	});
});

describe('arrêt pendant un avis', () => {
	it("n'envoie pas à la destination suivante", async () => {
		const h = await harness({ tasks: [], board: true, bureau: { destination: 'both' } });
		const held = h.dm(BOB.discordId).hold();
		await h.command('tache', { titre: 'T', assigne: BOB.discordId, pole: 'pole-tresorerie' });

		const stop = h.module.stop?.();
		held.release();
		await stop;

		expect(h.dm(BOB.discordId).messages).toHaveLength(1);
		expect(h.channel().messages).toEqual([]);
	});
});

describe("avis d'assignation", () => {
	const assign = (h: Awaited<ReturnType<typeof harness>>, to = BOB.discordId) =>
		h.command('tache', { titre: 'Acheter du *café*', assigne: to, echeance: '2026-12-30' });

	it("prévient un nouvel assigné, sauf s'il s'est assigné lui-même", async () => {
		const h = await harness({ tasks: [] });

		await assign(h);
		await assign(h, ADA.discordId);

		const [notice] = h.dm(BOB.discordId).messages;
		expect(notice?.text).toContain("On t'a confié une tâche.");
		expect(notice?.text).toContain('[Acheter du \\*café\\*](https://notion.invalid/new-1)');
		expect(h.dm(BOB.discordId).messages).toHaveLength(1);
		expect(h.dm().messages).toEqual([]);
	});

	it("suit le réglage d'assignation de la personne", async () => {
		const h = await harness({ tasks: [] });
		await h.repository.settings.saveMember(BOB.discordId, { assignmentNotice: false });

		await assign(h);

		expect(h.dm(BOB.discordId).messages).toEqual([]);
	});

	it('suit la destination : le salon du pôle, en ne mentionnant que la personne', async () => {
		const h = await harness({ tasks: [], board: true, bureau: { destination: 'channel' } });

		await h.command('tache', { titre: 'T', assigne: BOB.discordId, pole: 'pole-tresorerie' });

		expect(h.channel().messages).toMatchObject([
			{
				content: `<@${BOB.discordId}>, on t'a confié une tâche.`,
				allowedMentions: { users: [BOB.discordId] }
			}
		]);
		expect(h.channel().messages[0]?.text).not.toContain('notion.invalid');
	});

	it("ne prévient pas une personne qui n'a plus le rôle bureau", async () => {
		const h = await harness({ tasks: [] });
		h.roles.set(BOB.discordId, []);

		await assign(h);

		expect(h.dm(BOB.discordId).messages).toEqual([]);
	});

	it("ne retarde ni ne fait échouer l'action qui le cause", async () => {
		const h = await harness({ tasks: [] });
		const held = h.dm(BOB.discordId).hold();
		h.dm(BOB.discordId).fail(apiError(50013));

		const fake = await assign(h);

		expect(fake.followUp).toHaveBeenCalledTimes(1);
		held.release();
		await settle();
		expect(h.output()).toContain("avis d'assignation non envoyé");
		expect(h.output()).not.toContain('café');
	});

	it('signale aussi des messages privés fermés', async () => {
		const h = await harness({ tasks: [], board: true });
		h.dm(BOB.discordId).fail(apiError(50007));

		await h.command('tache', { titre: 'T', assigne: BOB.discordId, pole: 'pole-tresorerie' });

		expect(h.channel().messages).toHaveLength(1);
		expect(h.channel().messages[0]?.text).not.toContain('confié');
	});
});
