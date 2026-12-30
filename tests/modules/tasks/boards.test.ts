import { describe, expect, it, vi } from 'vitest';
import { TransientError } from '../../../src/core/errors.js';
import { createBoardsHarness, discordError, OTHER_POLE, POLE } from '../../support/boards.js';
import { settle, task } from '../../support/memoryStore.js';

const INITIAL = [
	task('a', { title: 'Relancer', poleIds: [POLE.id] }),
	task('b', { title: 'Fête', poleIds: [OTHER_POLE.id] })
];

/** Un tableau par pôle, installé. */
async function setup() {
	const harness = createBoardsHarness({ tasks: INITIAL });
	await harness.start();
	const channel = harness.add('5001');
	const other = harness.add('5002');
	await harness.run('installer', { channel });
	await harness.run('installer', { channel: other, pole: OTHER_POLE.id });
	const text = (messageId = '5001001', from = channel) =>
		from.messages.get(messageId)?.embed.description;
	/** Change un titre dans Notion, puis relit. */
	const rename = (id: string, title: string) => {
		harness.store.edit(id, { title });
		return harness.sync();
	};
	return { ...harness, channel, other, text, rename };
}

describe('tableaux', () => {
	it('met à jour le tableau du pôle changé, et lui seul', async () => {
		const { rename, text, channel, other } = await setup();

		await rename('a', 'Rappeler');

		expect(text()).toContain('Rappeler');
		expect(channel.edit).toHaveBeenCalledOnce();
		expect(other.edit).not.toHaveBeenCalled();
	});

	it('ne modifie rien quand le contenu est le même', async () => {
		const { store, sync, channel } = await setup();

		store.edit('a', { blockedByIds: ['b'] });
		await sync();

		expect(channel.edit).not.toHaveBeenCalled();
	});

	it('regroupe dix changements rapprochés en deux modifications au plus', async () => {
		const { rename, channel, text } = await setup();
		const gate = channel.hold();

		for (let index = 1; index <= 10; index += 1) {
			await rename('a', `Version ${String(index)}`);
		}
		gate.release();
		await settle();

		expect(channel.edit).toHaveBeenCalledTimes(2);
		expect(text()).toContain('Version 10');
	});

	it("n'attend pas un tableau pour mettre à jour les autres", async () => {
		const { rename, channel, other, text } = await setup();
		channel.hold();

		await rename('a', 'Retenu');
		await rename('b', 'Passe');

		expect(text('5002001', other)).toContain('Passe');
	});

	it("réinstaller un pôle déplace son tableau et supprime l'ancien message", async () => {
		const { run, add, channel, repository } = await setup();
		const moved = add('5003');

		await run('installer', { channel: moved });

		expect(channel.messages.size).toBe(0);
		expect(moved.messages.size).toBe(1);
		await expect(repository.boards.list()).resolves.toContainEqual({
			poleId: POLE.id,
			channelId: '5003',
			messageId: '5003001'
		});
	});

	it("installe même si l'ancien message ne se supprime pas", async () => {
		const { run, add, channel, output } = await setup();
		channel.fail(50013);

		const fake = await run('installer', { channel: add('5003') });

		expect(fake.sent[0]?.content).toContain('installé dans <#5003>');
		expect(output()).toContain('50013');
	});

	it("suit la base quand la réponse d'un déplacement s'est perdue", async () => {
		const { run, add, repository, rename } = await setup();
		const moved = add('5003');
		const save = repository.boards.save.bind(repository.boards);
		vi.spyOn(repository.boards, 'save').mockImplementationOnce(async (board) => {
			await save(board);
			throw new TransientError('réponse perdue');
		});

		await run('installer', { channel: moved });
		await rename('a', 'Rappeler');

		expect(moved.messages.get('5003002')?.embed.description).toContain('Rappeler');
	});

	it('republie un message supprimé et garde son identifiant', async () => {
		const { rename, channel, repository, text } = await setup();
		channel.messages.clear();

		await rename('a', 'Rappeler');

		expect(text('5001002')).toContain('Rappeler');
		await expect(repository.boards.list()).resolves.toContainEqual({
			poleId: POLE.id,
			channelId: '5001',
			messageId: '5001002'
		});
		await rename('a', 'Encore');
		expect(text('5001002')).toContain('Encore');
	});

	/** Avance l'horloge minute par minute, et dit à quelles minutes `calls` a grandi. */
	async function minutes(
		{ clock, job }: Awaited<ReturnType<typeof setup>>,
		count: number,
		calls: () => number
	): Promise<number[]> {
		const at: number[] = [];
		for (let minute = 1; minute <= count; minute += 1) {
			const before = calls();
			clock.now = new Date(clock.now.getTime() + 60_000);
			await job('tableaux');
			if (calls() > before) {
				at.push(minute);
			}
		}
		return at;
	}

	it("n'envoie pas à chaque minute quand la base refuse la republication", async () => {
		const harness = await setup();
		const { rename, channel, repository, job, text } = harness;
		await job('tableaux');
		channel.messages.clear();
		const save = vi.spyOn(repository.boards, 'save');
		save.mockRejectedValue(new TransientError('panne'));
		channel.send.mockClear();

		await rename('a', 'Rappeler');
		const sent = await minutes(harness, 30, () => channel.send.mock.calls.length);
		await rename('a', 'Encore');

		expect(sent).toEqual([15, 30]);
		expect(channel.send).toHaveBeenCalledTimes(3);
		expect(channel.messages.size).toBe(0);
		save.mockRestore();
		await minutes(harness, 15, () => channel.send.mock.calls.length);
		expect(text('5001005')).toContain('Encore');
	});

	it('espace de plus en plus les essais, et repart de zéro après un succès', async () => {
		const harness = await setup();
		const { rename, channel, job } = harness;
		await job('tableaux');
		const edits = () => channel.edit.mock.calls.length;
		for (let index = 0; index < 7; index += 1) {
			channel.fail(0);
		}

		await rename('a', 'Un');
		const first = await minutes(harness, 60, edits);
		const then = await minutes(harness, 20, edits);
		channel.fail(0);
		await rename('a', 'Deux');
		const again = await minutes(harness, 5, edits);

		expect(first).toEqual([1, 3, 7, 15, 30, 45, 60]);
		expect(then).toEqual([]);
		expect(again).toEqual([1]);
	});

	it.each(['installer', 'retirer'])(
		"supprime plus tard l'ancien message quand la base ne se relit pas non plus (%s)",
		async (subcommand) => {
			const { run, add, repository, channel, job, clock } = await setup();
			await job('tableaux');
			const { boards } = repository;
			const save = boards.save.bind(boards);
			const drop = boards.remove.bind(boards);
			const down = () => Promise.reject(new TransientError('panne'));
			vi.spyOn(boards, 'save').mockImplementationOnce((board) => save(board).then(down));
			vi.spyOn(boards, 'remove').mockImplementationOnce((poleId) => drop(poleId).then(down));
			const list = vi
				.spyOn(boards, 'list')
				.mockImplementationOnce(down)
				.mockImplementationOnce(down);
			await run(subcommand, { channel: add('5003') });
			expect(channel.messages.size).toBe(1);

			for (let minute = 0; minute < 2; minute += 1) {
				clock.now = new Date(clock.now.getTime() + 60_000);
				await job('tableaux');
			}

			expect(channel.messages.size).toBe(0);
			expect(list).toHaveBeenCalledTimes(3);
		}
	);

	it('retrouve Notion avec une tâche changée en une seule modification', async () => {
		const { rename, store, sync, channel } = await setup();
		store.fail('listChangedSince', new TransientError('panne'));
		await sync();
		channel.edit.mockClear();

		await rename('a', 'Rappeler');

		expect(channel.edit).toHaveBeenCalledOnce();
		expect(channel.edit.mock.calls[0]?.[1].embeds[0]?.toJSON().footer).toBeUndefined();
	});

	it("retire le tableau d'un salon supprimé, sans audit", async () => {
		const { rename, channels, repository, entries, output } = await setup();
		const audited = entries.length;
		channels.delete('5001');

		await rename('a', 'Rappeler');

		await expect(repository.boards.list()).resolves.toEqual([
			expect.objectContaining({ poleId: OTHER_POLE.id })
		]);
		expect(entries).toHaveLength(audited);
		expect(output()).toContain('salon disparu');
	});

	it("retire le tableau d'un salon inconnu à la modification", async () => {
		const { rename, channel, repository } = await setup();
		channel.fail(10003);

		await rename('a', 'Rappeler');

		await expect(repository.boards.list()).resolves.toHaveLength(1);
	});

	it.each([50001, 50013])(
		'garde le tableau sans accès (%i), alerte une fois et réessaie',
		async (code) => {
			const { rename, channel, repository, alert, text } = await setup();
			channel.fail(code);
			channel.fail(code);

			await rename('a', 'Un');
			await rename('a', 'Deux');

			expect(alert).toHaveBeenCalledOnce();
			expect(JSON.stringify(alert.mock.calls)).not.toContain('Deux');
			await expect(repository.boards.list()).resolves.toHaveLength(2);
			await rename('a', 'Trois');
			expect(text()).toContain('Trois');
		}
	);

	it('réessaie à la minute suivante après une panne, sans titre dans les journaux', async () => {
		const { rename, channel, job, sync, text, output, alert } = await setup();
		await job('tableaux');
		channel.fail(0);

		await rename('a', 'Secret');
		expect(text()).not.toContain('Secret');
		await sync();
		await job('tableaux');

		expect(text()).toContain('Secret');
		expect(alert).toHaveBeenCalledOnce();
		expect(JSON.stringify(alert.mock.calls)).not.toContain('Secret');
		expect(output()).not.toContain('Secret');
		channel.edit.mockClear();
		await job('tableaux');
		expect(channel.edit).not.toHaveBeenCalled();
	});

	it("espace les essais quand l'accès manque, avec une seule alerte", async () => {
		const { rename, channel, job, clock, text, alert } = await setup();
		await job('tableaux');
		for (let index = 0; index < 2; index += 1) {
			channel.fail(50013);
		}
		await rename('a', 'Plus tard');
		channel.edit.mockClear();
		const minutes = async (count: number) => {
			clock.now = new Date(clock.now.getTime() + count * 60_000);
			await job('tableaux');
		};

		await minutes(1);
		expect(channel.edit).not.toHaveBeenCalled();
		await minutes(15);
		await minutes(15);

		expect(channel.edit).toHaveBeenCalledTimes(2);
		expect(text()).toContain('Plus tard');
		expect(alert).toHaveBeenCalledOnce();
	});

	it('envoie avec un « nonce » imposé, neuf à chaque envoi voulu', async () => {
		const { run, channel, rename } = await setup();
		await run('installer', { channel });
		channel.messages.clear();
		await rename('a', 'Rappeler');

		const nonces = channel.sent.map(({ nonce }) => nonce ?? '');
		expect(channel.sent.every(({ enforceNonce }) => enforceNonce === true)).toBe(true);
		expect(nonces.every((nonce) => nonce.length > 0 && nonce.length <= 25)).toBe(true);
		expect(new Set(nonces).size).toBe(3);
	});

	it("ne double pas un tableau dont la réponse à l'envoi s'est perdue", async () => {
		const { rename, channel, job, sync, text, repository } = await setup();
		await job('tableaux');
		channel.messages.clear();
		channel.loseReply();

		await rename('a', 'Un');
		await rename('a', 'Deux');
		await sync();
		await job('tableaux');

		expect(channel.messages.size).toBe(1);
		expect(text('5001002')).toContain('Deux');
		await expect(repository.boards.list()).resolves.toContainEqual(
			expect.objectContaining({ poleId: POLE.id, messageId: '5001002' })
		);
	});

	it("ne double pas un tableau quand l'installation est relancée", async () => {
		const { run, add } = await setup();
		const moved = add('5003');
		moved.loseReply();

		await run('installer', { channel: moved });
		await run('installer', { channel: moved });

		expect(moved.messages.size).toBe(1);
	});

	it.each(['installer', 'retirer'])(
		"supprime l'ancien message quand la réponse de la base se perd (%s)",
		async (subcommand) => {
			const { run, add, repository, channel } = await setup();
			const { boards } = repository;
			const save = boards.save.bind(boards);
			const drop = boards.remove.bind(boards);
			const lost = () => Promise.reject(new TransientError('réponse perdue'));
			vi.spyOn(boards, 'save').mockImplementationOnce((board) => save(board).then(lost));
			vi.spyOn(boards, 'remove').mockImplementationOnce((poleId) => drop(poleId).then(lost));

			await run(subcommand, { channel: add('5003') });

			expect(channel.messages.size).toBe(0);
		}
	);

	it("signale un ancien message qui reste, pas celui qui n'existe plus", async () => {
		const { run, add, channel, output } = await setup();
		channel.messages.clear();
		await run('installer', { channel: add('5003') });
		expect(output()).not.toContain('10008');
	});

	it('signale un ancien salon qui ne se lit pas', async () => {
		const { run, add, guild, output } = await setup();
		const moved = add('5003');
		vi.spyOn(guild.channels, 'fetch').mockRejectedValueOnce(discordError(50001));

		await run('installer', { channel: moved });

		expect(output()).toContain('50001');
	});

	it('fait revenir dans la nuit un tableau supprimé à la main, sans autre changement', async () => {
		const { job, clock, channel } = await setup();
		await job('tableaux');
		channel.messages.clear();

		clock.now = new Date('2026-12-28T23:07:00Z');
		await job('tableaux');

		expect(channel.messages.size).toBe(1);
	});

	it('rattrape une panne de Notion survenue pendant la première installation', async () => {
		const harness = createBoardsHarness({ tasks: INITIAL });
		await harness.start();
		const channel = harness.add('5001');
		const gate = channel.hold();
		const installing = harness.run('installer', { channel });
		await settle();
		harness.store.fail('listChangedSince', new TransientError('panne'));

		await harness.sync();
		gate.release();
		await installing;

		expect(channel.messages.get('5001001')?.embed.footer?.text).toContain('Notion ne répond pas');
	});

	it('ne clignote pas quand seule la relecture complète échoue', async () => {
		const { store, sync, clock, channel } = await setup();
		clock.now = new Date('2026-12-29T03:00:00Z');

		for (let minute = 0; minute < 5; minute += 1) {
			store.fail('listPoles', new TransientError('panne'));
			await sync();
		}

		expect(channel.edit).not.toHaveBeenCalled();
	});

	it('actualise « en retard » au changement de jour de Paris, même sans la minute exacte', async () => {
		const { store, sync, job, clock, channel, text } = await setup();
		store.edit('a', { due: { start: '2026-12-28' } });
		await sync();
		await job('tableaux');
		channel.edit.mockClear();

		await job('tableaux');
		clock.now = new Date('2026-12-28T23:07:00Z');
		await job('tableaux');

		expect(channel.edit).toHaveBeenCalledOnce();
		expect(text()).toContain('en retard');
	});

	it('reprend le nom du pôle après la relecture complète', async () => {
		const { store, job, clock, channel } = await setup();
		await job('tableaux');
		store.directory.poles.splice(0, 1, { id: POLE.id, name: 'Finances' });

		clock.now = new Date('2026-12-29T06:00:00Z');
		await job('sync');
		await job('tableaux');

		expect(channel.messages.get('5001001')?.embed.title).toBe('Finances : 1 tâche ouverte');
	});

	it("montre l'heure des données quand Notion tombe, puis l'enlève", async () => {
		const { store, sync, channel } = await setup();
		const footer = () => channel.messages.get('5001001')?.embed.footer?.text;
		store.fail('listChangedSince', new TransientError('panne'));

		await sync();
		expect(footer()).toContain('Notion ne répond pas');
		await sync();

		expect(footer()).toBeUndefined();
		expect(channel.edit).toHaveBeenCalledTimes(2);
	});

	it("n'attend pas les tableaux au démarrage", async () => {
		const harness = createBoardsHarness({ tasks: INITIAL });
		const channel = harness.add('5001');
		await harness.repository.boards.save({ poleId: POLE.id, channelId: '5001', messageId: '1' });
		channel.hold();

		await harness.start();

		expect(channel.send).not.toHaveBeenCalled();
		expect(channel.messages.size).toBe(0);
	});

	it('actualise les tableaux enregistrés au démarrage', async () => {
		const harness = createBoardsHarness({ tasks: INITIAL });
		const channel = harness.add('5001');
		await harness.repository.boards.save({ poleId: POLE.id, channelId: '5001', messageId: '1' });

		await harness.start();

		expect(channel.messages.get('5001001')?.embed.description).toContain('Relancer');
	});

	it("ne compte pas les changements dans l'espacement des essais", async () => {
		const harness = await setup();
		const { rename, channel, job, text } = harness;
		await job('tableaux');
		for (let index = 0; index < 6; index += 1) {
			channel.fail(0);
		}

		for (let index = 1; index <= 5; index += 1) {
			await rename('a', `Version ${String(index)}`);
		}
		const tried = await minutes(harness, 20, () => channel.edit.mock.calls.length);

		expect(tried).toEqual([1, 3]);
		expect(text()).toContain('Version 5');
	});

	it('republie dans le même passage après une relecture, même si le temps passe', async () => {
		const { run, add, repository, channel, job, clock } = await setup();
		await job('tableaux');
		const { boards } = repository;
		const save = boards.save.bind(boards);
		const list = boards.list.bind(boards);
		const down = () => Promise.reject(new TransientError('panne'));
		vi.spyOn(boards, 'save').mockImplementationOnce((board) => save(board).then(down));
		vi.spyOn(boards, 'list')
			.mockImplementationOnce(down)
			.mockImplementationOnce(() => {
				clock.now = new Date(clock.now.getTime() + 50);
				return list();
			});
		const moved = add('5003');
		await run('installer', { channel: moved });

		clock.now = new Date(clock.now.getTime() + 60_000);
		await job('tableaux');

		expect(channel.messages.size).toBe(0);
		expect(moved.messages.size).toBe(1);
	});

	it("attend à l'arrêt la publication en cours, sans en commencer d'autre", async () => {
		const { rename, channel, other, repository, module } = await setup();
		channel.messages.clear();
		const gate = channel.hold();
		await rename('a', 'En cours');
		await rename('a', 'Trop tard');
		let stopped = false;

		const stopping = module.stop?.().then(() => {
			stopped = true;
		});
		await rename('b', 'Refusé');
		expect(stopped).toBe(false);
		gate.release();
		await stopping;

		expect(other.edit).not.toHaveBeenCalled();
		expect(channel.send).toHaveBeenCalledTimes(2);
		expect(channel.messages.size).toBe(1);
		await expect(repository.boards.list()).resolves.toContainEqual(
			expect.objectContaining({ poleId: POLE.id, messageId: '5001002' })
		);
	});

	it('suit les comptes associés et retirés, sans retarder la réponse', async () => {
		const harness = createBoardsHarness({
			tasks: [task('a', { poleIds: [POLE.id], assigneeIds: ['notion-ada'] })]
		});
		harness.store.directory.members.push({ id: 'notion-ada', name: 'Ada' });
		await harness.start();
		const channel = harness.add('5001');
		await harness.run('installer', { channel });
		const text = () => channel.messages.get('5001001')?.embed.description;
		const gate = channel.hold();

		const linked = await harness.compte('associer', 'notion-ada');
		expect(linked.sent).toHaveLength(1);
		expect(text()).toContain('Ada');
		gate.release();
		await settle();
		expect(text()).toContain('<@4000>');

		await harness.compte('retirer');
		expect(text()).toContain('Ada');
	});
});
