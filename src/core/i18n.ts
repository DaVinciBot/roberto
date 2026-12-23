/** Traduit une clé des locales, en remplaçant ses variables. */
export type Translate = (key: string, vars?: Record<string, string | number>) => string;
