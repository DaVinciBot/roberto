import { describe, expect, it, vi } from 'vitest';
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
		expect(message?.text).toContain('[Titre a](https://www.notion.so/a) · aujourd');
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
		expect(messages[0]?.text).not.toContain('notion.so');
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
		const long = `https://www.notion.so/${'x'.repeat(150)}`;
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
		expect(h.alert.mock.calls[0]).toMatchObject([{ source: 'tasks/envoi-rappels' }]);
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

	it('alerte dès le premier échec, même passager', async () => {
		const h = await harness();
		h.dm().fail(apiError(0, 503));
		await h.tickAt(NINE);
		expect(h.alert).toHaveBeenCalledOnce();
		await h.minutes(1);

		expect(h.alert).toHaveBeenCalledOnce();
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
		expect(h.alert).toHaveBeenCalledOnce();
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
		// Un essai raté, une panne : ni l'écriture ni sa correction n'alertent deux fois.
		expect(h.alert).toHaveBeenCalledOnce();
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

		expect(h.dm().attempts).toHaveLength(2);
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
	it("n'envoie plus rien une fois l'arrêt commencé", async () => {
		const h = await harness({ tasks: [] });
		const held = h.lookups.hold();
		await h.command('tache', { titre: 'T', assigne: BOB.discordId });

		const stop = h.module.stop?.();
		held.release();
		await stop;

		expect(h.dm(BOB.discordId).messages).toEqual([]);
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
		expect(notice?.text).toContain('[Acheter du \\*café\\*](https://www.notion.so/new-1)');
		expect(h.dm(BOB.discordId).messages).toHaveLength(1);
		expect(h.dm().messages).toEqual([]);
	});

	it("suit le réglage d'assignation de la personne", async () => {
		const h = await harness({ tasks: [] });
		await h.repository.settings.saveMember(BOB.discordId, { assignmentNotice: false });

		await assign(h);

		expect(h.dm(BOB.discordId).messages).toEqual([]);
	});

	it.each(['channel', 'both'] as const)(
		'reste un message privé quand les rappels vont en « %s »',
		async (destination) => {
			const h = await harness({ tasks: [], board: true, bureau: { destination } });

			await h.command('tache', { titre: 'T', assigne: BOB.discordId, pole: 'pole-tresorerie' });

			expect(h.dm(BOB.discordId).messages).toHaveLength(1);
			expect(h.channel().messages).toEqual([]);
		}
	);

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

/** Ada puis Bob : pendant que l'envoi à Ada est retenu, `change` agit avant celui de Bob. */
async function during(change: (h: Awaited<ReturnType<typeof harness>>) => unknown) {
	const h = await harness({ tasks: [adaTask('a'), bobTask('b')] });
	const held = h.dm().hold();
	h.clock.now = new Date(NINE);
	const running = h.tick();
	await settle();
	await change(h);
	held.release();
	await running;
	await settle();
	return h;
}

describe('pendant un passage', () => {
	it.each([
		[
			'le bureau coupe les rappels',
			(h: Awaited<ReturnType<typeof harness>>) =>
				h.command('rappels', { actif: false }, { subcommand: 'bureau' })
		],
		[
			'la personne les coupe',
			(h: Awaited<ReturnType<typeof harness>>) =>
				h.command('rappels', { actif: false }, { subcommand: 'moi', userId: BOB.discordId })
		],
		[
			'la personne repousse son heure',
			(h: Awaited<ReturnType<typeof harness>>) =>
				h.command('rappels', { heure: 18 }, { subcommand: 'moi', userId: BOB.discordId })
		],
		[
			'son association est retirée',
			(h: Awaited<ReturnType<typeof harness>>) =>
				h.command('compte', { membre: BOB.discordId }, { subcommand: 'retirer' })
		]
	])("n'envoie pas quand %s", async (_, change) => {
		const h = await during(change);

		expect(h.dm().messages).toHaveLength(1);
		expect(h.dm(BOB.discordId).messages).toEqual([]);
		await expect(sentToday(h, 'dm', BOB.discordId)).resolves.toBe(false);
	});

	it("n'annonce pas « aujourd'hui » après minuit", async () => {
		const h = await during((h) => {
			h.clock.now = new Date('2026-12-28T23:00:30Z');
		});

		expect(h.dm(BOB.discordId).messages).toEqual([]);
	});

	it('abandonne un envoi que minuit rattrape en cours de préparation', async () => {
		const h = await harness();
		const held = h.lookups.hold();
		h.clock.now = new Date(NINE);
		const running = h.tick();
		await settle();
		h.clock.now = new Date('2026-12-29T08:00:00Z');
		held.release();
		await running;

		expect(h.dm().messages).toEqual([]);
	});

	it('suit une destination changée entre-temps', async () => {
		const h = await harness({
			tasks: [adaTask('a', { poleIds: ['pole-tresorerie'] })],
			board: true
		});
		const held = h.lookups.hold();
		h.clock.now = new Date(NINE);
		const running = h.tick();
		await settle();
		await h.command('rappels', { destination: 'channel' }, { subcommand: 'moi' });
		held.release();
		await running;
		await h.minutes(1);

		expect(h.dm().messages).toEqual([]);
		expect(h.channel().messages).toHaveLength(1);
	});
});

describe('après une coupure ordinaire', () => {
	const offline = () => Object.assign(new Error('réseau'), { code: 'ENOTFOUND' });

	it('ne double pas un message arrivé, quelles que soient les erreurs suivantes', async () => {
		const h = await harness();
		h.dm().fail(timeout(), true);
		for (let index = 0; index < 6; index += 1) {
			h.dm().fail(offline());
		}

		await h.tickAt(NINE);
		await h.minutes(30);

		expect(h.dm().messages).toHaveLength(1);
		expect(h.dm().attempts).toHaveLength(2);
		await expect(sentToday(h)).resolves.toBe(true);
	});

	it.each([
		['un réseau coupé', offline()],
		['une erreur inconnue', new Error('inconnue')]
	])('ne tient pas %s pour un refus certain', async (_, error) => {
		const h = await harness();
		h.dm().fail(error, true);

		await h.tickAt(NINE);
		await h.minutes(30);

		expect(h.dm().messages).toHaveLength(1);
		await expect(sentToday(h)).resolves.toBe(true);
	});

	it('ne tient pas un refus qui suit une réponse perdue pour une preuve', async () => {
		const h = await harness();
		h.dm().fail(timeout(), true);
		h.dm().fail(apiError(50013));

		await h.tickAt(NINE);
		await h.minutes(30);

		expect(h.dm().messages).toHaveLength(1);
		await expect(sentToday(h)).resolves.toBe(true);
	});

	it("reste incertain à travers une panne avant l'envoi", async () => {
		const h = await harness();
		h.dm().fail(timeout(), true);
		await h.tickAt(NINE);
		h.dm().opening.fail(apiError(0, 503));

		await h.minutes(30);

		expect(h.dm().messages).toHaveLength(1);
	});

	it.each([
		['le message privé', 'dm', {}],
		['le salon', `channel:${CHANNEL}`, { destination: 'channel' as const }]
	])("réessaie longtemps quand %s ne s'ouvre pas : rien n'est parti", async (_, key, bureau) => {
		const tasks = [adaTask('a', { poleIds: ['pole-tresorerie'] })];
		const h = await harness({ tasks, board: true, bureau });
		const box = key === 'dm' ? h.dm() : h.channel();
		for (const error of [apiError(0, 503), timeout(), apiError(0, 503), timeout()]) {
			box.opening.fail(error);
		}

		await h.tickAt(NINE);
		await expect(sentToday(h, key)).resolves.toBe(false);
		await h.minutes(30);

		expect(box.messages).toHaveLength(1);
	});

	/** La base applique l'écriture, mais sa réponse se perd. */
	function loseRecordReply(h: Awaited<ReturnType<typeof harness>>, times: number) {
		const { reminders } = h.repository;
		const record = reminders.record.bind(reminders);
		let left = times;
		reminders.record = async (...args) => {
			await record(...args);
			if (left > 0) {
				left -= 1;
				throw new TransientError('réponse perdue');
			}
		};
	}

	it("corrige aussitôt une note dont la réponse s'est perdue", async () => {
		const h = await harness();
		loseRecordReply(h, 1);

		await h.tickAt(NINE);
		await expect(sentToday(h)).resolves.toBe(false);
		await h.restart();
		await h.minutes(1);

		expect(h.dm().messages).toHaveLength(1);
	});

	it("corrige la note à l'arrêt si la base ne répondait pas", async () => {
		const h = await harness();
		loseRecordReply(h, 2);

		await h.tickAt(NINE);
		await h.module.stop?.();
		await expect(sentToday(h)).resolves.toBe(false);
		await h.restart();
		await h.minutes(1);

		expect(h.dm().messages).toHaveLength(1);
	});

	it("journalise l'abandon dû au temps", async () => {
		const h = await harness();
		h.dm().fail(timeout(), true);
		await h.tickAt(NINE);

		await h.tickAt('2026-12-28T08:10:00Z');

		expect(h.output()).toContain('envoi incertain, rappel non réessayé');
	});

	it('ne réessaie que la destination qui a échoué sous « les deux »', async () => {
		const tasks = [adaTask('a', { poleIds: ['pole-tresorerie'] })];
		const h = await harness({ tasks, board: true, bureau: { destination: 'both' } });
		h.dm().fail(apiError(50013));

		await h.tickAt(NINE);
		await h.minutes(10);

		expect(h.channel().messages).toHaveLength(1);
		expect(h.channel().attempts).toHaveLength(1);
		expect(h.dm().messages).toHaveLength(1);
	});
});

describe('plus de 20 tâches', () => {
	it('sert chaque destination, sans relire Notion chaque minute', async () => {
		const late = Array.from({ length: 20 }, (_, index) =>
			adaTask(`r${String(index)}`, { due: { start: '2026-12-01' } })
		);
		const today = ['x', 'y', 'z'].map((id) => adaTask(id, { poleIds: ['pole-tresorerie'] }));
		const h = await harness({
			tasks: [...late, ...today],
			board: true,
			bureau: { destination: 'channel' }
		});

		await h.tickAt(NINE);
		await h.minutes(10);

		expect(h.dm().messages).toHaveLength(1);
		expect(h.channel().messages[0]?.text).toContain('Titre x');
		expect(h.store.count('get')).toBe(23);
	});
});

describe('Notion trop lent', () => {
	const two = [adaTask('a'), bobTask('b')];

	it("ne relit plus rien dans le passage après une panne, et compte la patience d'un seul début", async () => {
		const h = await harness({ tasks: two });
		h.store.fail('get', new TransientError('Notion'));

		await h.tickAt(NINE);
		expect(h.store.count('get')).toBe(1);
		h.store.fail('get', new TransientError('Notion'));
		await h.tickAt('2026-12-28T10:00:00Z');

		expect(h.dm().messages[0]?.text).toContain('datent');
		expect(h.dm(BOB.discordId).messages[0]?.text).toContain('datent');
	});

	it("s'arrête sans attendre la lecture en cours ni en commencer d'autres", async () => {
		const h = await harness({ tasks: [adaTask('a'), adaTask('c')] });
		const held = h.store.hold('get');
		h.clock.now = new Date(NINE);
		void h.tick();
		await settle();

		let stopped = false;
		void h.module.stop?.().then(() => {
			stopped = true;
		});
		await settle();
		expect(stopped).toBe(true);
		held.release();
		await settle();

		expect(h.store.count('get')).toBe(1);
		expect(h.dm().messages).toEqual([]);
	});
});

describe('messages privés fermés : le signalement', () => {
	const tasks = [adaTask('a', { poleIds: ['pole-tresorerie'] })];

	it.each([
		['reste pris quand son sort est inconnu', timeout(), false],
		['est rendu après un refus certain', apiError(50013), true]
	])('%s', async (_, error, free) => {
		const h = await harness({ tasks, board: true });
		h.dm().fail(apiError(50007));
		h.channel().fail(error);

		await h.tickAt(NINE);

		await expect(h.repository.dmFailures.claimNotice(ADA.discordId)).resolves.toBe(free);
	});
});

describe('alertes', () => {
	it('signale une panne différente même si une autre dure', async () => {
		const h = await harness({ tasks: [adaTask('a'), bobTask('b')] });
		for (let index = 0; index < 20; index += 1) {
			h.dm().fail(apiError(50013));
		}
		h.dm(BOB.discordId).fail(apiError(50035, 400));

		await h.tickAt(NINE);

		expect(h.alert).toHaveBeenCalledTimes(2);
	});
});

describe('un passage par jour', () => {
	const none = () => harness({ tasks: [adaTask('a', { due: { start: '2027-02-01' } })] });
	const appear = async (h: Awaited<ReturnType<typeof harness>>) => {
		h.store.edit('a', { due: { start: '2026-12-28' } });
		await h.module.jobs.find(({ name }) => name === 'sync')?.run(h.clock.now);
	};

	it('laisse au lendemain une tâche apparue après un passage sans rien', async () => {
		const h = await none();
		await h.tickAt(NINE);

		await appear(h);
		await h.minutes(60);
		expect(h.dm().messages).toEqual([]);

		await h.restart();
		await h.minutes(1);
		expect(h.dm().messages).toHaveLength(1);
	});

	it.each(['moi', 'bureau'])('évalue une heure repoussée (%s)', async (subcommand) => {
		const h = await none();
		await h.tickAt(NINE);
		await appear(h);

		await h.command('rappels', { heure: 11 }, { subcommand });
		await h.minutes(30);
		expect(h.dm().messages).toEqual([]);
		await h.tickAt('2026-12-28T10:00:00Z');

		expect(h.dm().messages).toHaveLength(1);
	});

	it("ne relit les réglages personnels qu'une fois par jour", async () => {
		const h = await none();
		const member = vi.spyOn(h.repository.settings, 'member');

		await h.tickAt('2026-12-28T06:00:00Z');
		await h.minutes(5);
		await h.tickAt(NINE);
		await h.minutes(5);

		expect(member).toHaveBeenCalledTimes(2);
	});
});

describe("changement d'heure d'automne", () => {
	it("envoie à 9 h, heure d'hiver", async () => {
		const tasks = [adaTask('a', { due: { start: '2027-10-31' } })];
		const h = await harness({ tasks, at: '2027-10-31T05:00:00Z' });

		await h.tickAt('2027-10-31T07:00:00Z');
		expect(h.dm().messages).toEqual([]);
		await h.tickAt('2027-10-31T08:00:00Z');

		expect(h.dm().messages).toHaveLength(1);
	});
});

type Harness = Awaited<ReturnType<typeof harness>>;

const later = (h: Harness, seconds: number) => {
	h.clock.now = new Date(h.clock.now.getTime() + seconds * 1000);
};

/** Le prochain envoi privé à Ada rend sa réponse après ce délai. */
function slowSend(h: Harness, seconds: number): void {
	const { send } = h.dm();
	const real = send.getMockImplementation();
	if (!real) {
		throw new Error('envoi sans doublure');
	}
	send.mockImplementationOnce(async (payload) => {
		try {
			return await real(payload);
		} finally {
			later(h, seconds);
		}
	});
}

describe("fenêtre du « nonce » quand l'horloge avance pendant un envoi", () => {
	const offline = () => Object.assign(new Error('réseau'), { code: 'ENOTFOUND' });

	it("compte depuis le départ de l'envoi, pas depuis son échec", async () => {
		const h = await harness();
		h.dm().fail(timeout(), true);
		h.dm().fail(offline());
		slowSend(h, 60);

		await h.tickAt(NINE);
		await h.minutes(30);

		expect(h.dm().messages).toHaveLength(1);
	});

	it('ne laisse plus partir un essai dont les renvois sortiraient de la fenêtre', async () => {
		const h = await harness();
		h.dm().fail(timeout(), true);
		await h.tickAt(NINE);

		// 110 s et jusqu'à 45 s de renvois : au-delà de 150 s.
		await h.tickAt('2026-12-28T08:01:50Z');

		expect(h.dm().attempts).toHaveLength(1);
	});

	it('revérifie la fenêtre après la préparation', async () => {
		const h = await harness();
		h.dm().fail(timeout(), true);
		await h.tickAt(NINE);
		const held = h.dm().opening.hold();
		h.clock.now = new Date('2026-12-28T08:01:00Z');
		const running = h.tick();
		await settle();

		later(h, 120);
		held.release();
		await running;

		expect(h.dm().attempts).toHaveLength(1);
		expect(h.output()).toContain('envoi incertain, rappel non réessayé');
	});

	it('la revérifie encore après la note en base', async () => {
		const h = await harness();
		h.dm().fail(timeout(), true);
		await h.tickAt(NINE);
		const { reminders } = h.repository;
		const record = reminders.record.bind(reminders);
		reminders.record = async (...args) => {
			await record(...args);
			later(h, 120);
		};

		await h.minutes(1);

		expect(h.dm().attempts).toHaveLength(1);
	});
});

/** Ces pages échouent à chaque lecture, les autres se lisent. */
function unreadable(h: Harness, ...ids: string[]): () => void {
	const real = h.store.get.bind(h.store);
	h.store.get = (id) =>
		ids.includes(id) ? Promise.reject(new TransientError('Notion')) : real(id);
	return () => {
		h.store.get = real;
	};
}

const PUT_OFF = 'rappels reportés, Notion ne répond pas';

describe('une page Notion illisible', () => {
	const served = (h: Harness, id: string) => h.dm(id).messages.map(({ text }) => text);

	it('ne retient ni les autres ni, au bout de 2 heures, la personne concernée', async () => {
		const h = await harness({ tasks: [adaTask('a'), adaTask('b'), bobTask('c')] });
		unreadable(h, 'b');

		await h.tickAt(NINE);
		await h.minutes(1);
		expect(served(h, BOB.discordId)).toHaveLength(1);
		expect(served(h, ADA.discordId)).toEqual([]);
		await h.minutes(118);
		expect(served(h, ADA.discordId)).toEqual([]);
		await h.minutes(2);

		expect(served(h, ADA.discordId)).toHaveLength(1);
		expect(served(h, ADA.discordId)[0]).toContain('datent');
		expect(served(h, BOB.discordId)[0]).not.toContain('datent');
	});

	it('partagée par deux personnes, les sert toutes deux au bout de 2 heures', async () => {
		const shared = adaTask('x', { assigneeIds: [ADA.notionId, BOB.notionId] });
		const h = await harness({ tasks: [shared] });
		unreadable(h, 'x');

		await h.tickAt(NINE);
		await h.minutes(121);

		for (const id of [ADA.discordId, BOB.discordId]) {
			expect(served(h, id)).toHaveLength(1);
			expect(served(h, id)[0]).toContain('datent');
		}
		expect(h.alert).toHaveBeenCalledOnce();
	});

	it('une panne de toutes les pages se compte depuis son début', async () => {
		const h = await harness({ tasks: [adaTask('a'), bobTask('c')] });
		unreadable(h, 'a', 'c');

		await h.tickAt(NINE);
		await h.minutes(119);
		expect(served(h, ADA.discordId)).toEqual([]);
		await h.minutes(2);

		expect(served(h, ADA.discordId)).toHaveLength(1);
		expect(served(h, BOB.discordId)).toHaveLength(1);
	});

	it('oublie une panne après un passage sans échec', async () => {
		const h = await harness({ tasks: [adaTask('a'), bobTask('c')] });
		await h.repository.settings.saveMember(BOB.discordId, { hour: 13 });
		const repair = unreadable(h, 'a');
		await h.tickAt(NINE);
		repair();
		await h.minutes(2);
		unreadable(h, 'c');

		await h.tickAt('2026-12-28T12:00:00Z');

		expect(served(h, BOB.discordId)).toEqual([]);
	});

	it('journalise une fois par passage reporté, sans titre', async () => {
		const h = await harness({ tasks: [adaTask('a'), bobTask('c')] });
		unreadable(h, 'a', 'c');

		await h.tickAt(NINE);

		expect(h.output().split(PUT_OFF)).toHaveLength(2);
		expect(h.output()).not.toContain('Titre');
		await h.minutes(1);
		expect(h.output().split(PUT_OFF)).toHaveLength(3);
	});
});

describe('patience et ordre pendant une panne', () => {
	it("un passage qui n'a rien pu lire ne relance pas les 2 heures", async () => {
		const h = await harness();
		h.store.fail('get', new TransientError('Notion'));
		await h.tickAt(NINE);
		const { list } = h.repository.accounts;
		h.repository.accounts.list = () => Promise.reject(new TransientError('base'));
		await h.minutes(118);
		h.repository.accounts.list = list;
		unreadable(h, 'a');

		await h.minutes(2);

		expect(h.dm().messages).toHaveLength(1);
		expect(h.dm().messages[0]?.text).toContain('datent');
	});

	it("sert vite une personne lisible, malgré la page toujours en échec d'une autre", async () => {
		const h = await harness({ tasks: [adaTask('a'), bobTask('c')] });
		const repair = unreadable(h, 'a', 'c');
		// Les deux échouent, un passage chacune : Notion n'est plus relu après un échec.
		await h.tickAt(NINE);
		await h.minutes(1);
		repair();
		unreadable(h, 'a');

		await h.minutes(2);

		expect(h.dm(BOB.discordId).messages).toHaveLength(1);
		expect(h.dm(BOB.discordId).messages[0]?.text).not.toContain('datent');
	});
});

describe('alertes par sorte et par jour', () => {
	it('ne recommence pas quand deux codes alternent', async () => {
		const h = await harness();
		for (let index = 0; index < 20; index += 1) {
			h.dm().fail(apiError(index % 2 === 0 ? 50013 : 50035, 400));
		}

		await h.tickAt(NINE);
		await h.minutes(60);

		expect(h.alert).toHaveBeenCalledTimes(2);
	});

	it('donne un code au salon inutilisable, pour le distinguer', async () => {
		const h = await harness({
			tasks: [adaTask('a', { poleIds: ['pole-tresorerie'] })],
			board: true,
			bureau: { destination: 'channel' }
		});
		const { channels } = h.guild;
		await h.tickAt('2026-12-28T07:59:30Z');
		Object.assign(channels, { fetch: () => Promise.resolve(null) });

		await h.tickAt(NINE);

		expect(h.alert).toHaveBeenCalledWith(
			expect.objectContaining({
				error: expect.objectContaining({ code: 'reminder_channel_unusable' }) as unknown
			})
		);
	});
});

describe('marque des messages privés fermés', () => {
	it("reste quand la prendre échoue : un signalement d'avant peut la tenir", async () => {
		const tasks = [adaTask('a', { poleIds: ['pole-tresorerie'] })];
		const h = await harness({ tasks, board: true });
		const clear = vi.spyOn(h.repository.dmFailures, 'clear');
		h.repository.dmFailures.claimNotice = () => Promise.reject(new TransientError('base'));
		h.dm().fail(apiError(50007));

		await h.tickAt(NINE);

		expect(clear).not.toHaveBeenCalled();
		expect(h.channel().messages).toEqual([]);
	});
});
