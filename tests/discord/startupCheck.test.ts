import { describe, expect, it } from 'vitest';
import { checkStartup } from '../../src/discord/startupCheck.js';
import { BUREAU_ROLE_ID, fakeStartupGuild } from '../support/discord.js';
import { command, job, moduleOf, moduleWith } from './fixtures.js';

const modules = [
	moduleOf({
		commands: [{ ...command, botPermissions: { ViewChannel: 'Voir', SendMessages: 'Écrire' } }],
		jobs: [{ ...job, botPermissions: { SendMessages: 'Relancer' } }]
	})
];

describe('checkStartup', () => {
	it('ne signale rien quand tout est en place', () => {
		const guild = fakeStartupGuild({ permissions: ['ViewChannel', 'SendMessages'] });

		expect(checkStartup(guild, modules, BUREAU_ROLE_ID)).toEqual([]);
	});

	it('signale un rôle bureau introuvable, par son identifiant seulement', () => {
		const guild = fakeStartupGuild({ permissions: [] });

		const problems = checkStartup(guild, [], '9999');

		expect(problems).toHaveLength(1);
		expect(problems[0]).toMatch(/bureau.*9999/);
	});

	it('signale chaque permission manquante avec les fonctions touchées', () => {
		const guild = fakeStartupGuild({ permissions: ['ViewChannel'] });

		const problems = checkStartup(guild, modules, BUREAU_ROLE_ID);

		expect(problems).toHaveLength(1);
		expect(problems[0]).toContain('SendMessages');
		expect(problems[0]).toContain('menage / clear, menage / purge');
	});

	it('signale Administrator sans cacher les permissions réellement absentes', () => {
		const guild = fakeStartupGuild({ permissions: ['Administrator'] });

		const problems = checkStartup(guild, [moduleWith('EmbedLinks')], BUREAU_ROLE_ID);

		expect(problems).toHaveLength(2);
		expect(problems[0]).toContain('Administrator');
		expect(problems[1]).toContain('EmbedLinks');
	});

	it('signale un membre du bot inconnu au lieu de lever', () => {
		const guild = fakeStartupGuild({ permissions: null });

		const problems = checkStartup(guild, modules, '9999');

		expect(problems).toHaveLength(2);
		expect(problems[1]).toMatch(/permissions du bot/);
	});
});
