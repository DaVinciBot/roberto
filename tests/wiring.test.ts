import { describe, expect, it } from 'vitest';
import type { Translate } from '../src/core/i18n.js';
import { loadModules } from '../src/modules.js';
import { buildModules } from '../src/wiring.js';
import { moduleOf } from './discord/fixtures.js';
import { config, moduleDeps } from './support/modules.js';

const key = 'bonjour:salut' as Parameters<Translate>[0];

describe('buildModules', () => {
	const deps = { ...moduleDeps, t: (name: string) => name };

	it("n'active que l'aide sans bloc de configuration", () => {
		const { tasks: _tasks, ...bare } = config;

		expect(buildModules(bare, deps).map((module) => module.name)).toEqual(['help']);
	});

	it('active les tâches avec leur bloc', () => {
		expect(buildModules(config, deps).map((module) => module.name)).toEqual(['tasks', 'help']);
	});
});

describe('loadModules', () => {
	const locales = { fr: { salut: 'Bonjour !' }, en: { salut: 'Hello!' } };

	it('charge les textes depuis la définition de chaque module, sans autre branchement', () => {
		const { modules, i18n } = loadModules(
			() => [moduleOf({ name: 'bonjour', locales })],
			moduleDeps
		);

		expect(modules.map((module) => module.name)).toEqual(['bonjour']);
		expect(i18n.public(key)).toBe('Bonjour !');
		expect(i18n.forLocale('en-GB')(key)).toBe('Hello!');
	});

	it('donne aux modules une traduction publique, lue à chaque appel', () => {
		let t: Translate = () => '';
		loadModules((deps) => {
			t = deps.t;
			return [moduleOf({ name: 'bonjour', locales })];
		}, moduleDeps);

		expect(t(key)).toBe('Bonjour !');
	});
});
