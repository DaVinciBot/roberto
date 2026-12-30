import { describe, expect, it, vi } from 'vitest';
import { TransientError } from '../../../src/core/errors.js';
import { ACTOR, createCompteHarness, OTHER } from '../../support/compteHarness.js';
import { BUREAU_ROLE_ID } from '../../support/discord.js';

const only = (content: string) => [{ content, private: true }];

describe('/compte associer', () => {
	it.each([
		['soi', ACTOR],
		["quelqu'un d'autre", OTHER]
	])('associe %s, en privé et sans mention active', async (_, id) => {
		const { run, repository, entries } = await createCompteHarness();

		const fake = await run('associer', { id });

		expect(fake.sent).toEqual(only(`C'est fait : compte Notion Ada associé à <@${id}>.`));
		expect(fake.followUp).toHaveBeenCalledWith(
			expect.objectContaining({ allowedMentions: { parse: [] } })
		);
		await expect(repository.accounts.list()).resolves.toEqual([
			{ discordId: id, notionId: 'notion-ada' }
		]);
		expect(entries).toEqual([
			expect.objectContaining({ actorId: ACTOR, action: 'account.link', target: id })
		]);
	});

	it('diffère sa réponse avant de toucher la base', async () => {
		const { run, repository } = await createCompteHarness();
		const link = vi.spyOn(repository.accounts, 'link');

		const fake = await run('associer');

		expect(fake.deferReply.mock.invocationCallOrder[0]).toBeLessThan(
			link.mock.invocationCallOrder[0] ?? 0
		);
	});

	it.each([
		['avec le rôle', [BUREAU_ROLE_ID], 1],
		['sans le rôle', ['9999'], 0]
	])("lit les rôles d'un membre en cache, %s", async (_, roleIds, linked) => {
		const { run, repository } = await createCompteHarness();

		await run('associer', { roleIds, cached: true });

		await expect(repository.accounts.list()).resolves.toHaveLength(linked);
	});

	it.each([
		['un membre sans le rôle bureau', { roleIds: ['9999'] }],
		['une personne partie du serveur', { roleIds: null }]
	])('refuse %s', async (_, target) => {
		const { run, repository, entries } = await createCompteHarness();

		const fake = await run('associer', target);

		expect(fake.sent).toEqual(
			only(
				`<@${ACTOR}> n'a pas le rôle du Bureau. Donne-lui ce rôle, puis relance \`/compte associer\`.`
			)
		);
		await expect(repository.accounts.list()).resolves.toEqual([]);
		expect(entries).toEqual([]);
	});

	it('refuse un bot', async () => {
		const { run, repository } = await createCompteHarness();

		const fake = await run('associer', { bot: true });

		expect(fake.sent).toEqual(
			only("Un bot n'a pas de compte Notion. Choisis un membre du Bureau.")
		);
		await expect(repository.accounts.list()).resolves.toEqual([]);
	});

	it('refuse un texte saisi sans choisir de proposition', async () => {
		const { run, repository } = await createCompteHarness();

		const fake = await run('associer', {}, 'Ada');

		expect(fake.sent[0]?.content).toContain('choisis un nom dans la liste');
		await expect(repository.accounts.list()).resolves.toEqual([]);
	});

	it('dit quand le compte Notion est déjà pris, et par qui', async () => {
		const { run } = await createCompteHarness();
		await run('associer', { id: OTHER });

		const fake = await run('associer');

		expect(fake.sent).toEqual(
			only(
				`Le compte Notion Ada est déjà associé à <@${OTHER}>. Lance \`/compte retirer\` sur cette personne, puis recommence.`
			)
		);
	});

	it('dit quand le membre a déjà un compte', async () => {
		const { run } = await createCompteHarness();
		await run('associer');

		const fake = await run('associer', {}, 'notion-emile');

		expect(fake.sent).toEqual(
			only(
				`<@${ACTOR}> a déjà un compte Notion associé : Ada. Lance \`/compte retirer\` sur ce membre, puis recommence.`
			)
		);
	});

	it('dit quand les deux côtés sont pris', async () => {
		const { run } = await createCompteHarness();
		await run('associer');
		await run('associer', { id: OTHER }, 'notion-emile');

		const fake = await run('associer', {}, 'notion-emile');

		expect(fake.sent[0]?.content).toBe(
			`<@${ACTOR}> a déjà un compte Notion associé (Ada), et le compte Émile Zoé est associé à <@${OTHER}>. Lance \`/compte retirer\` sur ces deux personnes, puis recommence.`
		);
	});

	it("dit qu'il n'y a rien à faire quand l'association existe déjà", async () => {
		const { run } = await createCompteHarness();
		await run('associer');

		const fake = await run('associer');

		expect(fake.sent).toEqual(
			only(`Le compte Notion Ada est déjà associé à <@${ACTOR}> : tu n'as rien à faire.`)
		);
	});

	it('nomme qui tient le compte, même quand la mémoire ne le savait pas', async () => {
		const { run, repository } = await createCompteHarness();
		await repository.accounts.link({ discordId: OTHER, notionId: 'notion-ada' });

		const fake = await run('associer');

		expect(fake.sent).toEqual(
			only(
				`Le compte Notion Ada est déjà associé à <@${OTHER}>. Lance \`/compte retirer\` sur cette personne, puis recommence.`
			)
		);
	});

	it('guide encore quand la base refuse et ne se laisse pas relire', async () => {
		const { run, repository } = await createCompteHarness();
		await repository.accounts.link({ discordId: OTHER, notionId: 'notion-ada' });
		vi.spyOn(repository.accounts, 'list').mockRejectedValueOnce(new TransientError('panne'));

		const fake = await run('associer');

		expect(fake.sent).toEqual(
			only(
				`L'un de ces deux comptes est déjà associé. Lance \`/compte retirer\` sur <@${ACTOR}>, puis recommence.`
			)
		);
	});

	it('échappe le Markdown des noms', async () => {
		const { run } = await createCompteHarness([{ id: 'notion-ada', name: '**Ada**' }]);

		const fake = await run('associer');

		expect(fake.sent[0]?.content).toBe(
			"C'est fait : compte Notion \\*\\*Ada\\*\\* associé à <@4000>."
		);
	});

	it('audite un échec de la base, sans nom ni titre dans les journaux', async () => {
		const { run, repository, entries, output } = await createCompteHarness();
		vi.spyOn(repository.accounts, 'link').mockRejectedValueOnce(new TransientError('panne'));

		const fake = await run('associer');

		expect(fake.sent).toEqual(only('Un service ne répond pas. Réessaie plus tard.'));
		expect(entries).toEqual([
			expect.objectContaining({ action: 'account.link', result: 'failure' })
		]);
		expect(output() + JSON.stringify(entries)).not.toContain('Ada');
	});
});

describe('/compte retirer', () => {
	it.each([
		['un membre du bureau', { id: OTHER }],
		['une personne partie ou sans le rôle', { id: OTHER, roleIds: null }]
	])('retire %s et annonce les réglages effacés', async (_, target) => {
		const { run, repository, entries } = await createCompteHarness();
		await run('associer', { id: OTHER });

		const fake = await run('retirer', target);

		expect(fake.sent).toEqual(
			only(
				`L'association de <@${OTHER}> avec Notion est retirée. Ses réglages de rappel personnels sont effacés aussi.`
			)
		);
		await expect(repository.accounts.list()).resolves.toEqual([]);
		expect(entries.at(-1)).toEqual(
			expect.objectContaining({ action: 'account.unlink', target: OTHER, result: 'success' })
		);
	});

	it("dit quand il n'y avait pas d'association", async () => {
		const { run } = await createCompteHarness();

		const fake = await run('retirer');

		expect(fake.sent).toEqual(
			only(
				`<@${ACTOR}> n'a aucun compte Notion associé : il n'y a rien à retirer. Pour en associer un, lance \`/compte associer\`.`
			)
		);
	});
});
