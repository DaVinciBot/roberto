import { describe, expect, it, vi } from 'vitest';
import { TransientError } from '../../../src/core/errors.js';
import { createBoardsHarness, OTHER_POLE, POLE } from '../../support/boards.js';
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

	it("supprime la republication que la base n'enregistre pas, puis recommence", async () => {
		const { rename, channel, repository, text } = await setup();
		channel.messages.clear();
		vi.spyOn(repository.boards, 'save').mockRejectedValueOnce(new TransientError('panne'));

		await rename('a', 'Rappeler');
		expect(channel.messages.size).toBe(0);
		await rename('a', 'Encore');

		expect(text('5001003')).toContain('Encore');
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

	it('réessaie après une autre panne de Discord, sans titre dans les journaux', async () => {
		const { rename, channel, job, clock, text, output, alert } = await setup();
		channel.fail(0);

		await rename('a', 'Secret');
		clock.now = new Date('2026-12-29T00:00:00Z');
		await job('tableaux');

		expect(text()).toContain('Secret');
		expect(alert).not.toHaveBeenCalled();
		expect(output()).not.toContain('Secret');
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
});
