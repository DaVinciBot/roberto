// Les clés que connaît i18next : celles des textes français.
import 'i18next';
import type { LocaleResources } from './i18n.js';

declare module 'i18next' {
	interface CustomTypeOptions {
		defaultNS: 'core';
		resources: LocaleResources;
	}
}
