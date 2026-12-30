import { ChannelType } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import { TransientError } from '../../../src/core/errors.js';
import { createI18n } from '../../../src/core/i18n.js';
import { syncCommands } from '../../../src/discord/sync.js';
import {
	createBoardsHarness,
	OTHER_POLE,
	POLE,
	type ChannelOptions
} from '../../support/boards.js';
import { fakeCommandGuild } from '../../support/discord.js';

const READABLE = 'Tous ceux qui voient ce salon peuvent lire le tableau, même hors du Bureau.';

async function setup() {
	const harness = createBoardsHarness();
	await harness.start();
	return harness;
}

const said = (content: string) => [{ content, private: true }];

describe('/tableau installer', () => {
	it('publie, enregistre, audite et prévient que le salon est lisible', async () => {
		const { run, add, repository, entries } = await setup();
		const channel = add('5001');

		const fake = await run('installer', { channel });

		expect(fake.sent).toEqual(
			said(`Tableau du pôle 💰 Trésorerie installé dans <#5001>. ${READABLE}`)
		);
		const [board] = await repository.boards.list();
		expect(board).toEqual({ poleId: POLE.id, channelId: '5001', messageId: '5001001' });
		expect(channel.messages.get('5001001')?.allowedMentions).toEqual({ parse: [] });
		expect(entries).toEqual([
			{
				actorId: '4000',
				action: 'board.install',
				target: POLE.id,
				details: { channelId: '5001' },
				result: 'success'
			}
		]);
	});

	it('prend le salon courant quand aucun salon est donné', async () => {
		const { run, add } = await setup();
		const here = add('5001');

		await run('installer', { here });

		expect(here.messages.size).toBe(1);
	});

	it.each<[string, ChannelOptions, string]>([
		[
			'hors catégorie',
			{ parentId: '8999', bureauSees: false, bot: [] },
			"<#5001> n'est pas dans une catégorie autorisée pour les tableaux. Choisis un salon de l'une de ces catégories : <#8000>."
		],
		[
			'sans catégorie',
			{ parentId: null },
			"<#5001> n'est pas dans une catégorie autorisée pour les tableaux. Choisis un salon de l'une de ces catégories : <#8000>."
		],
		[
			'invisible pour le bureau',
			{ bureauSees: false, bot: [] },
			'Le Bureau ne voit pas <#5001>. Ouvre ce salon au rôle du Bureau, ou choisis un autre salon.'
		],
		[
			'sans aucune permission',
			{ bot: [] },
			'Il me manque des permissions dans <#5001> : « Voir les salons », « Envoyer des messages », « Intégrer des liens ». Ajoute-les-moi dans les réglages du salon, puis recommence.'
		],
		[
			'sans intégration de liens',
			{ bot: ['ViewChannel', 'SendMessages'] },
			'Il me manque des permissions dans <#5001> : « Intégrer des liens ». Ajoute-les-moi dans les réglages du salon, puis recommence.'
		],
		[
			'non textuel',
			{ type: ChannelType.GuildAnnouncement },
			"Un tableau s'installe dans un salon textuel. Choisis-en un avec l'option « salon »."
		]
	])('refuse un salon %s', async (_, options, expected) => {
		const { run, add, repository } = await setup();
		const channel = add('5001', options);

		const fake = await run('installer', { channel });

		expect(fake.sent).toEqual(said(expected));
		expect(channel.send).not.toHaveBeenCalled();
		await expect(repository.boards.list()).resolves.toEqual([]);
	});

	it('audite un refus comme un échec', async () => {
		const { run, add, entries } = await setup();

		await run('installer', { channel: add('5001', { bureauSees: false }) });

		expect(entries).toEqual([
			expect.objectContaining({ action: 'board.install', result: 'failure' })
		]);
	});

	it("refuse le salon d'un autre pôle", async () => {
		const { run, add } = await setup();
		const channel = add('5001');
		await run('installer', { channel });

		const fake = await run('installer', { channel, pole: OTHER_POLE.id });

		expect(fake.sent).toEqual(
			said(
				'<#5001> porte déjà le tableau du pôle 💰 Trésorerie. Choisis un autre salon, ou lance `/tableau retirer` pour ce pôle.'
			)
		);
		expect(channel.messages.size).toBe(1);
	});

	it('refuse un pôle inconnu', async () => {
		const { run, add } = await setup();
		const channel = add('5001');

		const fake = await run('installer', { channel, pole: 'inconnu' });

		expect(fake.sent).toEqual(
			said('Je ne connais pas ce pôle. Relance la commande et choisis-le dans la liste proposée.')
		);
		expect(channel.send).not.toHaveBeenCalled();
	});

	it('supprime le message quand la base refuse, sans nom dans les journaux', async () => {
		const { run, add, repository, entries, output } = await setup();
		const channel = add('5001');
		vi.spyOn(repository.boards, 'save').mockRejectedValueOnce(new TransientError('panne'));

		const fake = await run('installer', { channel });

		expect(fake.sent).toEqual(said('Un service ne répond pas. Réessaie plus tard.'));
		expect(channel.send).toHaveBeenCalledOnce();
		expect(channel.messages.size).toBe(0);
		expect(entries).toEqual([expect.objectContaining({ result: 'failure' })]);
		expect(output() + JSON.stringify(entries)).not.toContain('Trésorerie');
	});

	it('audite un envoi refusé par Discord', async () => {
		const { run, add, repository, entries } = await setup();
		const channel = add('5001');
		channel.fail(50013);

		await run('installer', { channel });

		await expect(repository.boards.list()).resolves.toEqual([]);
		expect(entries).toEqual([expect.objectContaining({ result: 'failure' })]);
	});
});

describe('/tableau retirer', () => {
	it('retire le tableau, supprime son message et audite', async () => {
		const { run, add, repository, entries } = await setup();
		const channel = add('5001');
		await run('installer', { channel });

		const fake = await run('retirer');

		expect(fake.sent).toEqual(said('Tableau du pôle 💰 Trésorerie retiré.'));
		expect(channel.messages.size).toBe(0);
		await expect(repository.boards.list()).resolves.toEqual([]);
		expect(entries.at(-1)).toEqual({
			actorId: '4000',
			action: 'board.remove',
			target: POLE.id,
			details: { channelId: '5001' },
			result: 'success'
		});
	});

	it("dit quand le pôle n'a pas de tableau", async () => {
		const { run, entries } = await setup();

		const fake = await run('retirer');

		expect(fake.sent).toEqual(
			said("Le pôle 💰 Trésorerie n'a pas de tableau : il n'y a rien à retirer.")
		);
		expect(entries).toEqual([
			{ actorId: '4000', action: 'board.remove', target: POLE.id, result: 'failure' }
		]);
	});

	it('audite un échec de la base', async () => {
		const { run, add, repository, entries } = await setup();
		await run('installer', { channel: add('5001') });
		vi.spyOn(repository.boards, 'remove').mockRejectedValueOnce(new TransientError('panne'));

		await run('retirer');

		await expect(repository.boards.list()).resolves.toHaveLength(1);
		expect(entries.at(-1)).toEqual(
			expect.objectContaining({ action: 'board.remove', result: 'failure' })
		);
	});
});

describe('déclaration de /tableau', () => {
	it('propose tous les pôles à installer, et ceux qui ont un tableau à retirer', async () => {
		const { run, add, suggest } = await setup();
		await run('installer', { channel: add('5001') });

		await expect(suggest('installer')).resolves.toEqual([
			{ name: '🎉 Events', value: OTHER_POLE.id },
			{ name: '💰 Trésorerie', value: POLE.id }
		]);
		await expect(suggest('retirer')).resolves.toEqual([{ name: POLE.name, value: POLE.id }]);
	});

	it('déclare deux sous-commandes et un salon textuel', async () => {
		const { module } = await setup();
		const { guild, set } = fakeCommandGuild([]);

		await syncCommands(guild, [module], createI18n({ tasks: module.locales }));

		const sent = JSON.parse(JSON.stringify(set.mock.calls[0]?.[0])) as {
			name: string;
			options: { name: string; options: { channel_types?: number[] }[] }[];
		}[];
		const command = sent.find(({ name }) => name === 'tableau');
		expect(command?.options.map(({ name }) => name)).toEqual(['installer', 'retirer']);
		expect(command?.options[0]?.options[1]?.channel_types).toEqual([ChannelType.GuildText]);
	});
});
