import { globSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createI18n } from '../../src/core/i18n.js';
import { PERMISSIONS, type PermissionName } from '../../src/core/permissions.js';
import { localeDifferences } from './localeFiles.js';

const fr = {
	salut: 'Salut {{nom}}',
	seulementFr: 'Seulement en français',
	tache_one: '{{count}} tâche',
	tache_other: '{{count}} tâches'
};
const en = { salut: 'Hi {{nom}}', tache_one: '{{count}} task', tache_other: '{{count}} tasks' };

// Comme le fera chaque module pour ses propres locales.
declare module '../../src/core/i18n.js' {
	interface LocaleResources {
		essai: typeof fr;
	}
}

const i18n = createI18n({ essai: { fr, en } });

describe('createI18n', () => {
	it.each(['fr', 'de', 'es-ES', 'ja'])('répond en français à la langue %s', (locale) => {
		expect(i18n.forLocale(locale)('essai:salut', { nom: 'Ada' })).toBe('Salut Ada');
	});

	it.each(['en-GB', 'en-US'])('donne à %s les textes de sa langue de base', (locale) => {
		expect(i18n.forLocale(locale)('essai:salut', { nom: 'Ada' })).toBe('Hi Ada');
	});

	it('parle français en public', () => {
		expect(i18n.public('essai:salut', { nom: 'Ada' })).toBe('Salut Ada');
	});

	it('donne le français quand la clé manque en anglais', () => {
		expect(i18n.forLocale('en-US')('essai:seulementFr')).toBe('Seulement en français');
	});

	it.each([
		['fr', 0, '0 tâche'],
		['fr', 1, '1 tâche'],
		['fr', 2, '2 tâches'],
		['fr', 1_000_000, '1000000 tâches'],
		['en-GB', 0, '0 tasks'],
		['en-GB', 1, '1 task'],
		['en-GB', 2, '2 tasks']
	])('accorde en %s pour %i', (locale, count, expected) => {
		expect(i18n.forLocale(locale)('essai:tache', { count })).toBe(expected);
	});

	it.each(['<b> & "c" \'d\' /', '{{reference}}', '{{nom}}', '$t(core:error.unexpected)'])(
		'insère %s tel quel',
		(value) => {
			expect(i18n.public('essai:salut', { nom: value })).toBe(`Salut ${value}`);
		}
	);

	it("rend la clé quand même le français ne l'a pas", () => {
		// @ts-expect-error une clé absente de fr.json ne doit pas compiler
		expect(i18n.forLocale('en-US')('core:error.inconnue')).toBe('core:error.inconnue');
	});

	it('garde les textes communs, même si un module prend leur espace de noms', () => {
		const own = createI18n({ core: { fr: {} } });

		expect(own.public('core:error.unavailable')).not.toBe('core:error.unavailable');
	});

	it("n'a aucun état partagé entre deux instances", () => {
		const other = createI18n({ essai: { fr: { salut: 'Bonjour' } } });

		expect(other.public('essai:salut')).toBe('Bonjour');
		expect(i18n.public('essai:salut', { nom: 'Ada' })).toBe('Salut Ada');
	});
});

describe('textes communs', () => {
	it("donne la référence d'une erreur inattendue", () => {
		expect(i18n.public('core:error.unexpected', { reference: 'abc123' })).toContain('abc123');
	});

	it('nomme la permission manquante', () => {
		const permission = i18n.public('core:permission.EmbedLinks');

		expect(i18n.public('core:error.missingPermission', { permission })).toContain(permission);
	});

	it.each(['notAllowed', 'expiredComponent', 'unavailable'] as const)('a un texte %s', (name) => {
		expect(i18n.public(`core:error.${name}`)).not.toBe(`core:error.${name}`);
	});

	it.each(Object.keys(PERMISSIONS) as PermissionName[])('nomme la permission %s', (name) => {
		expect(i18n.public(`core:permission.${name}`)).not.toBe(`core:permission.${name}`);
	});
});

describe('fichiers de langue', () => {
	const read = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as object;
	const files = globSync('src/**/locales/*.json');

	it('ont les clés et les variables de fr.json', () => {
		expect(files.map((file) => basename(file))).toContain('fr.json');
		for (const file of files) {
			const reference = read(join(dirname(file), 'fr.json'));

			expect(localeDifferences(reference, read(file)), file).toEqual([]);
		}
	});

	it("signale les écarts d'un fichier fautif", () => {
		const faulty = { salut: 'Hi {{name}}', tache_one: '{{count}} task', autre: 'x' };

		expect(localeDifferences(fr, faulty)).toEqual([
			'variables différentes : salut',
			'clé manquante : seulementFr',
			'clé manquante : tache',
			'clé en trop : tache_one',
			'clé en trop : autre'
		]);
	});

	it("accepte d'autres formes de pluriel, et une forme sans la variable", () => {
		const other = { ...en, seulementFr: 'x', tache_one: 'one task', tache_many: '{{count}}' };

		expect(localeDifferences(fr, other)).toEqual([]);
	});
});
