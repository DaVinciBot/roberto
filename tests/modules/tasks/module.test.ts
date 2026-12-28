import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAlerter } from '../../../src/adapters/alerts.js';
import { DataError, TransientError } from '../../../src/core/errors.js';
import { syncCommands } from '../../../src/discord/sync.js';
import { STATUSES } from '../../../src/modules/tasks/domain/task.js';
import { createTasksModule } from '../../../src/modules/tasks/index.js';
import { buildModules } from '../../../src/wiring.js';
import { captureLogger } from '../../adapters/support.js';
import { setup } from '../../support/app.js';
import { createBoardsHarness, POLE } from '../../support/boards.js';
import { createCompteHarness, MEMBERS } from '../../support/compteHarness.js';
import {
	BUREAU_ROLE_ID,
	fakeAppGuild,
	fakeCommandGuild,
	fakeGuild
} from '../../support/discord.js';
import { createMemoryRepository } from '../../support/memoryRepository.js';
import { createMemoryStore, settle, task } from '../../support/memoryStore.js';
import { config, moduleDeps } from '../../support/modules.js';

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('autocomplétion de /compte associer', () => {
	it.each(['', 'emile', 'ÉMILE', 'zoe', 'nobody'])(
		'filtre sans casse ni accents : « %s »',
		async (typed) => {
			const { suggest } = await createCompteHarness();

			const names = (await suggest(typed)).map((choice) => choice.name);

			const expected = { '': ['Ada', 'Émile Zoé'], nobody: [] }[typed] ?? ['Émile Zoé'];
			expect(names).toEqual(expected);
		}
	);

	it('donne les identifiants Notion et exclut les comptes pris, sans réseau', async () => {
		const { run, suggest, store } = await createCompteHarness();
		await run('associer');
		const calls = store.calls.length;

		await expect(suggest('')).resolves.toEqual([{ name: 'Émile Zoé', value: 'notion-emile' }]);
		expect(store.calls).toHaveLength(calls);
	});

	it('se limite à 25 entrées et à 100 caractères', async () => {
		const members = Array.from({ length: 30 }, (_, index) => ({
			id: `notion-${String(index)}`,
			name: `${String(index).padStart(2, '0')}${'x'.repeat(97)}😀`
		}));
		const { suggest } = await createCompteHarness(members);

		const choices = await suggest('');

		expect(choices).toHaveLength(25);
		// L'émoji, coupé en deux par la limite, est retiré entier.
		expect(choices[0]?.name).toBe(`00${'x'.repeat(97)}`);
	});
});

const RAPPELS_OPTIONS = ['actif', 'heure', 'avant', 'retard', 'destination', 'assignation'];

describe('commande /compte', () => {
	it('déclare ses commandes, masquées, avec des options des locales', async () => {
		const { module, i18n } = await createCompteHarness();
		const { guild, set } = fakeCommandGuild([]);

		await syncCommands(guild, [module], i18n);

		expect(set.mock.calls[0]?.[0]).toEqual([
			expect.objectContaining({
				name: 'compte',
				default_member_permissions: '0',
				options: [
					expect.objectContaining({
						name: 'associer',
						options: [
							expect.objectContaining({ name: 'membre', type: 6, required: true }),
							expect.objectContaining({ name: 'notion', required: true, autocomplete: true })
						]
					}),
					expect.objectContaining({
						name: 'retirer',
						options: [expect.objectContaining({ name: 'membre', type: 6, required: true })]
					})
				]
			}),
			expect.objectContaining({
				name: 'rappels',
				default_member_permissions: '0',
				options: [
					expect.objectContaining({
						name: 'bureau',
						options: RAPPELS_OPTIONS.map((name): unknown => expect.objectContaining({ name }))
					}),
					expect.objectContaining({
						name: 'moi',
						options: [...RAPPELS_OPTIONS, 'reinitialiser'].map((name): unknown =>
							expect.objectContaining({ name })
						)
					})
				]
			}),
			expect.objectContaining({ name: 'tableau', default_member_permissions: '0' }),
			expect.objectContaining({
				name: 'tache',
				default_member_permissions: '0',
				options: [
					expect.objectContaining({ name: 'titre', required: true, max_length: 200 }),
					expect.objectContaining({ name: 'assigne', type: 6, required: false }),
					expect.objectContaining({ name: 'echeance', autocomplete: true }),
					expect.objectContaining({
						name: 'priorite',
						choices: [
							expect.objectContaining({ name: '🟢 Basse', value: 'Basse' }),
							expect.objectContaining({ value: 'Moyenne' }),
							expect.objectContaining({ value: 'Haute' }),
							expect.objectContaining({ value: 'Urgente' })
						]
					}),
					expect.objectContaining({ name: 'pole', autocomplete: true })
				]
			}),
			expect.objectContaining({
				name: 'Créer une tâche',
				type: 3,
				default_member_permissions: '0'
			}),
			expect.objectContaining({
				name: 'taches',
				default_member_permissions: '0',
				options: [
					expect.objectContaining({ name: 'personne', type: 6, required: false }),
					expect.objectContaining({ name: 'pole', autocomplete: true }),
					expect.objectContaining({
						name: 'statut',
						choices: STATUSES.map((status): unknown => expect.objectContaining({ value: status }))
					}),
					expect.objectContaining({ name: 'en-retard', type: 5, required: false })
				]
			})
		]);
		expect(JSON.stringify(set.mock.calls[0]?.[0])).not.toContain('tasks:');
		for (const { access } of [...module.commands, ...module.components]) {
			expect(access).toEqual({ anyOf: ['bureau'] });
		}
		expect(module.components.map(({ kind, action }) => `${kind} ${action}`)).toEqual([
			'button new',
			'button retry',
			'modal create',
			'menu pole',
			'button card',
			'button mine',
			'button open',
			'button page',
			'button modify',
			'button status',
			'button cancel',
			'menu pick',
			'menu status',
			'modal edit'
		]);
		expect(module.jobs.map((job) => job.name)).toEqual(['sync', 'tableaux', 'rappels', 'menage']);
	});
});

function tasksModule(missing: string[]) {
	const journal = captureLogger();
	const store = createMemoryStore(() => new Date());
	store.directory.members.push(...MEMBERS);
	vi.spyOn(store, 'checkSchema').mockResolvedValue(missing);
	const repository = createMemoryRepository();
	const list = vi.spyOn(repository.accounts, 'list');
	if (!config.tasks) {
		throw new Error('configuration inerte sans tâches');
	}
	const module = createTasksModule(config.tasks, {
		...moduleDeps,
		logger: journal.logger,
		t: (key) => key,
		repository,
		store,
		bureauRoleId: BUREAU_ROLE_ID
	});
	return { module, store, list, journal };
}

describe('démarrage du module', () => {
	it('charge les comptes puis le cache', async () => {
		const { module, store, list } = tasksModule([]);
		const listAll = vi.spyOn(store, 'listAll');
		const permissions = ['ViewChannel', 'SendMessages', 'EmbedLinks'] as const;
		const { app, sources } = setup([module], fakeAppGuild({ permissions }));

		await app.start();

		expect(list).toHaveBeenCalledOnce();
		expect(listAll).toHaveBeenCalledOnce();
		expect(list.mock.invocationCallOrder[0]).toBeLessThan(listAll.mock.invocationCallOrder[0] ?? 0);
		expect(sources()).toEqual([]);
		await app.stop();
	});

	it("reste arrêté et nomme les champs dans l'alerte quand la base ne convient pas", async () => {
		const { module, store, list, journal } = tasksModule(['Assignés', 'Priorité : Urgente']);
		const { app, alert, entries, exit, discord } = setup([module]);
		const send = vi.fn<typeof fetch>(() => Promise.resolve(new Response(null, { status: 204 })));
		const webhook = createAlerter('https://alertes.invalid', {
			store: { save: () => Promise.resolve() },
			logger: captureLogger().logger,
			fetch: send,
			now: () => new Date()
		});
		alert.mockImplementation((input) => webhook.alert(input));

		await app.start();
		await vi.waitFor(() => {
			expect(send).toHaveBeenCalled();
		});

		expect(JSON.stringify(send.mock.calls)).toContain('Assignés, Priorité : Urgente');
		expect(journal.entries()).toContainEqual(
			expect.objectContaining({ level: 'error', missing: ['Assignés', 'Priorité : Urgente'] })
		);
		expect(list).not.toHaveBeenCalled();
		expect(store.count('listAll')).toBe(0);
		expect(entries()).toContainEqual(expect.objectContaining({ msg: 'bot démarré' }));
		expect(discord.destroy).not.toHaveBeenCalled();
		expect(exit).not.toHaveBeenCalled();
		await app.stop();
	});
});

describe('démarrage repris', () => {
	const down = () => new TransientError('panne');
	type Harness = ReturnType<typeof createBoardsHarness>;

	it.each([
		[
			'le schéma',
			(h: Harness) => {
				h.store.fail('checkSchema', down());
			}
		],
		[
			'les comptes',
			(h: Harness) => void vi.spyOn(h.repository.accounts, 'list').mockRejectedValueOnce(down())
		],
		[
			'les tâches',
			(h: Harness) => {
				h.store.fail('listAll', down());
			}
		],
		[
			'les pôles',
			(h: Harness) => {
				h.store.fail('listPoles', down());
			}
		],
		[
			'les tableaux',
			(h: Harness) => void vi.spyOn(h.repository.boards, 'list').mockRejectedValueOnce(down())
		]
	])('ne publie rien tant que %s ne se lisent pas, puis une seule fois', async (_, fail) => {
		const h = createBoardsHarness({ tasks: [task('a', { poleIds: [POLE.id] })] });
		const channel = h.add('5001');
		channel.messages.set('1', { embed: {}, components: [], allowedMentions: undefined });
		await h.repository.boards.save({ poleId: POLE.id, channelId: '5001', messageId: '1' });
		fail(h);

		await expect(h.start()).rejects.toThrow(TransientError);
		await settle();
		expect(channel.edit).not.toHaveBeenCalled();

		await h.start();
		expect(channel.edit).toHaveBeenCalledOnce();

		// Les abonnements ne sont pas doublés : un changement, une publication.
		h.store.edit('a', { title: 'Nouveau' });
		await h.sync();
		expect(channel.edit).toHaveBeenCalledTimes(2);
		expect(channel.send).not.toHaveBeenCalled();
	});

	it("un démarrage qui finit après l'arrêt ne publie rien", async () => {
		const h = createBoardsHarness();
		const channel = h.add('5001');
		await h.repository.boards.save({ poleId: POLE.id, channelId: '5001', messageId: '1' });
		const gate = h.store.hold('listAll');
		const started = h.start();
		await settle();

		await h.module.stop?.();
		gate.release();
		await started;

		expect(channel.edit).not.toHaveBeenCalled();
		expect(channel.send).not.toHaveBeenCalled();
	});
});

describe('liste trop longue pour une alerte', () => {
	const names = Array.from({ length: 30 }, (_, index) => `Champ numéro ${String(index + 10)}`);
	/** La limite d'une valeur dans une alerte. */
	const LIMIT = 200;

	it.each([
		[
			'montre des noms entiers puis le nombre des autres',
			names,
			/, Champ numéro \d\d et \d+ autres, voir le journal$/
		],
		[
			'accorde au singulier',
			['a'.repeat(150), 'b'.repeat(60)],
			/^a{150} et 1 autre, voir le journal$/
		],
		['compte les noms quand aucun ne tient', ['a'.repeat(250)], /^1 nom, voir le journal$/]
	])('%s', async (_, missing, expected) => {
		const { module } = tasksModule(missing);

		const failure: unknown = await module.start?.(fakeGuild()).catch((error: unknown) => error);

		const code = failure instanceof DataError ? (failure.code ?? '') : '';
		expect(code).toMatch(expected);
		expect(code.length).toBeLessThanOrEqual(LIMIT);
		const shown = code.split(' et ')[0]?.split(', ') ?? [];
		if (code.includes(' autres')) {
			expect(missing).toEqual(expect.arrayContaining(shown));
			expect(shown.length + Number(/et (\d+)/.exec(code)?.[1])).toBe(missing.length);
		}
	});
});

describe('wiring', () => {
	it('construit le module sans rien envoyer', () => {
		const send = vi.fn();
		vi.stubGlobal('fetch', send);

		const modules = buildModules(config, { ...moduleDeps, t: (key) => key });

		expect(modules.map((module) => module.name)).toEqual(['tasks']);
		expect(send).not.toHaveBeenCalled();
	});
});
