/* `/help`, à travers le vrai routeur. */

import type { EmbedBuilder } from 'discord.js';
import { describe, expect, it } from 'vitest';
import type { CommandDefinition, ModuleDefinition } from '../../../src/discord/definitions.js';
import { createRouter } from '../../../src/discord/router.js';
import { loadModules } from '../../../src/modules.js';
import { createHelpModule } from '../../../src/modules/help/index.js';
import { buildModules } from '../../../src/wiring.js';
import { command, moduleOf } from '../../discord/fixtures.js';
import { privately } from '../../discord/routerHarness.js';
import { BUREAU_ROLE_ID, fakeInteraction, GUILD_ID } from '../../support/discord.js';
import { config, moduleDeps } from '../../support/modules.js';

type Build = Parameters<typeof loadModules>[0];

async function help(build: Build, roleIds = [BUREAU_ROLE_ID]) {
	const { modules, i18n } = loadModules(build, moduleDeps);
	const route = createRouter(
		{ guildId: GUILD_ID, roles: { bureau: BUREAU_ROLE_ID } },
		{ ...moduleDeps, modules, i18n, isAvailable: () => true }
	);
	const fake = fakeInteraction({ commandName: 'help', roleIds, appPermissions: [] });
	await route(fake.interaction);
	const messages = [...fake.reply.mock.calls, ...fake.followUp.mock.calls].map(([one]) => one);
	const texts = messages.flatMap(({ embeds = [] }) =>
		embeds.map((embed) => (embed as EmbedBuilder).toJSON().description ?? '')
	);
	return { fake, modules, messages, texts, i18n };
}

/** L'aide et un module qui a ces commandes. */
const withCommands =
	(...commands: CommandDefinition[]): Build =>
	(): ModuleDefinition[] => [moduleOf({ commands }), createHelpModule(() => commands)];

describe('/help', () => {
	it('explique toutes les commandes actives, la sienne comprise, en privé', async () => {
		const { fake, modules, messages, texts, i18n } = await help((deps) =>
			buildModules(config, deps)
		);
		const text = texts.join('\n\n');

		for (const { name } of modules.flatMap(({ commands }) => commands)) {
			expect(text).toMatch(new RegExp(`(/|« )${name}\\b`));
		}
		expect(text).toContain(
			[
				'**`/compte associer <membre> <notion>`**',
				i18n.public('tasks:compte.associer.description'),
				`- \`membre\` : ${i18n.public('tasks:compte.member')}`,
				`- \`notion\` : ${i18n.public('tasks:compte.notion')}`
			].join('\n')
		);
		expect(text).toContain('**`/tableau installer <pole> [salon]`**');
		expect(text).toContain('**`/taches [personne] [pole] [statut] [en-retard]`**');
		expect(text).toContain('**`/tache`**\n');
		expect(text).toContain('**« Créer une tâche » (clic droit');
		expect(text).toContain('**`/help`**\n');
		// Aucune clé de texte restée sans traduction.
		expect(text).not.toMatch(/(tasks|help):\w/);
		expect(fake.sent.every((sent) => sent.private)).toBe(true);
		expect(messages[0]?.allowedMentions).toEqual({ parse: [] });
	});

	it("descend dans les groupes de sous-commandes, sans la commande seule qu'on ne peut lancer", async () => {
		const grouped: CommandDefinition = {
			...command,
			build: (builder) =>
				void builder.addSubcommandGroup((group) =>
					group
						.setName('salon')
						.setDescription('Salons')
						.addSubcommand((sub) => sub.setName('vider').setDescription('Vide un salon'))
				)
		};
		const { texts } = await help(withCommands(grouped));

		expect(texts.join()).toContain('**`/clear salon vider`**\nVide un salon');
		expect(texts.join()).not.toContain('**`/clear`**');
	});

	it('répartit une aide trop longue en plusieurs messages privés, sans rien perdre', async () => {
		const many = Array.from({ length: 80 }, (_, index) => ({
			...command,
			name: `commande-${String(index)}`
		}));
		const { fake, texts } = await help(withCommands(...many));

		expect(texts.length).toBeGreaterThan(1);
		expect(texts.every((text) => text.length <= 4096)).toBe(true);
		for (const { name } of many) {
			expect(texts.join('\n')).toContain(`\`/${name}\``);
		}
		expect(fake.sent.every((sent) => sent.private)).toBe(true);
	});

	it("refuse qui n'a pas le rôle du bureau", async () => {
		const { fake, i18n } = await help(withCommands(command), []);

		expect(fake.reply.mock.calls).toEqual([[privately(i18n.public('core:error.notAllowed'))]]);
	});
});
