/*
 * Textes montrés aux membres. Ils vivent dans les `locales/` ; le français fait
 * référence et remplace tout ce qui manque à une autre langue.
 */

import { createInstance, type ParseKeys, type Resource } from 'i18next';
import fr from './locales/fr.json' with { type: 'json' };

/**
 * Espaces de noms et leurs textes français, d'où viennent les clés typées. Chaque
 * module ajoute le sien par fusion de déclarations :
 * `declare module '../../core/i18n.js' { interface LocaleResources { tasks: typeof fr } }`.
 */
export interface LocaleResources {
	core: typeof fr;
}

/** `<espace de noms>:<clé>`, sans les suffixes de pluriel. */
export type TranslationKey = Extract<
	ParseKeys<(keyof LocaleResources)[]>,
	`${keyof LocaleResources}:${string}`
>;

/** Traduit une clé des locales, en remplaçant ses variables. */
export type Translate = (key: TranslationKey, vars?: Record<string, string | number>) => string;

export interface I18n {
	/** Traduit dans la langue du client Discord, par exemple `en-GB`. */
	forLocale(locale: string): Translate;
	/** Pour les messages publics : en français. */
	readonly public: Translate;
}

export type LocaleBundles = Record<string, { fr: object; en?: object }>;

/** `bundles` associe à l'espace de noms de chaque module ses fichiers de langue. */
export function createI18n(bundles: LocaleBundles): I18n {
	const all: LocaleBundles = { ...bundles, core: { fr } };
	const resources: Resource = { fr: {}, en: {} };
	for (const [namespace, locales] of Object.entries(all)) {
		for (const [language, texts] of Object.entries(locales)) {
			resources[language] = { ...resources[language], [namespace]: texts };
		}
	}

	const instance = createInstance();
	// Synchrone : les textes sont déjà là.
	void instance.init({
		resources,
		ns: Object.keys(all),
		defaultNS: 'core',
		lng: 'fr',
		fallbackLng: 'fr',
		initAsync: false,
		// Une clé absente partout revient entière, avec son espace de noms.
		appendNamespaceToMissingKey: true,
		// Discord n'est pas du HTML.
		interpolation: { escapeValue: false }
	});

	const translator = (locale: string): Translate => {
		// Le typage d'i18next exige les variables de chaque clé ; `Translate` reste simple.
		const t = instance.getFixedT(locale) as unknown as Translate;
		return (key, vars) => t(key, vars);
	};

	return { forLocale: translator, public: translator('fr') };
}
