import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { permissionsPage } from '../../scripts/generatePermissions.js';
import { renderPermissions } from '../../src/discord/permissionsPage.js';
import { command, component, job, moduleOf, moduleWith } from '../discord/fixtures.js';

const PAGE = new URL('../../docs/permissions.md', import.meta.url);
const directory = mkdtempSync(join(tmpdir(), 'roberto-'));

afterAll(() => {
	rmSync(directory, { recursive: true, force: true });
});

describe('docs/permissions.md', () => {
	it('est égal à ce que les modules déclarent (sinon : pnpm docs:permissions)', () => {
		expect(readFileSync(PAGE, 'utf8')).toBe(permissionsPage());
	});

	it("n'est pas réécrit à l'import du script, qui l'écrit sur demande", async () => {
		const before = statSync(PAGE).mtimeMs;
		vi.resetModules();
		const { writePermissionsPage } = await import('../../scripts/generatePermissions.js');

		expect(statSync(PAGE).mtimeMs).toBe(before);
		const target = join(directory, 'permissions.md');
		expect(existsSync(target)).toBe(false);
		writePermissionsPage(target);
		expect(readFileSync(target, 'utf8')).toBe(permissionsPage());
	});
});

describe("sans aucune variable d'environnement", () => {
	it('donne la même page', () => {
		const expected = permissionsPage();
		const env = process.env;
		process.env = {};
		try {
			expect(permissionsPage()).toBe(expected);
			expect(permissionsPage()).toBe(readFileSync(PAGE, 'utf8'));
		} finally {
			process.env = env;
		}
	});
});

describe('renderPermissions', () => {
	it("annonce d'abord que le fichier est généré, et par quelle commande", () => {
		expect(renderPermissions([]).split('\n')[0]).toMatch(/généré.*pnpm docs:permissions/);
	});

	it("dit sans détour qu'aucune permission n'est demandée sans module", () => {
		const page = renderPermissions([]);

		expect(page).toContain("Aucune permission n'est demandée.");
		expect(page).toContain('`permissions=0`');
		expect(page).toContain('### Guilds');
		expect(page).toMatch(/toujours demandé par le client/);
	});

	it("explique chaque permission puis chaque fonction, dans l'ordre du catalogue", () => {
		const modules = [
			moduleOf({
				commands: [{ ...command, botPermissions: { SendMessages: 'Confirmer' } }],
				components: [{ ...component, botPermissions: { ViewChannel: 'Lire' } }],
				jobs: [{ ...job, botPermissions: { SendMessages: 'Relancer' } }]
			})
		];

		const page = renderPermissions(modules);

		expect(page).toContain(
			[
				'### ViewChannel',
				'',
				"Voir un salon et lire ce qui s'y passe.",
				'',
				'- menage / confirm : Lire',
				'',
				'### SendMessages',
				'',
				'Écrire des messages dans un salon.',
				'',
				'- menage / clear : Confirmer',
				'- menage / purge : Relancer'
			].join('\n')
		);
		expect(page).toContain('`permissions=3072`');
		expect(page).not.toContain('client_id');
	});

	it('renvoie à la documentation de Discord, même sans module', () => {
		const page = renderPermissions([]);

		expect(page).toContain('(https://docs.discord.com/developers/events/gateway#list-of-intents)');
		expect(page).toContain('(https://docs.discord.com/developers/topics/permissions)');
	});

	it('nomme les fonctions qui ont besoin de chaque intent', () => {
		const modules = [moduleOf({ jobs: [{ ...job, intents: { Guilds: 'Lister les salons' } }] })];

		expect(renderPermissions(modules)).toContain('- menage / purge : Lister les salons');
	});

	it('garde une raison sur une seule ligne', () => {
		const module = moduleOf({
			commands: [{ ...command, botPermissions: { ViewChannel: 'Voir\n## le salon' } }]
		});

		expect(renderPermissions([module])).toContain('- menage / clear : Voir ## le salon\n');
	});

	it('rend tels quels le Markdown et le HTML des noms et des raisons', () => {
		const module = moduleOf({
			name: 'a_*b*',
			commands: [
				{
					...command,
					botPermissions: { ViewChannel: 'Voir <salon> <!-- [ici](x) `là` &amp; \\ ~~non~~' }
				}
			]
		});

		expect(renderPermissions([module])).toContain(
			String.raw`- a\_\*b\* / clear : Voir \<salon\> \<!-- \[ici\](x) \`là\` \&amp; \\ \~\~non\~\~`
		);
	});

	it('est déterministe et finit par un seul retour à la ligne, sans retour chariot', () => {
		const modules = [moduleWith('ViewChannel', 'EmbedLinks')];
		const page = renderPermissions(modules);

		expect(renderPermissions(modules)).toBe(page);
		expect(page).toMatch(/[^\n]\n$/);
		expect(page).not.toContain('\r');
	});
});
