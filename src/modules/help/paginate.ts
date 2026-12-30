/** Limite de Discord pour le texte d'un encadré. */
const MAX_LENGTH = 4096;

/** Réunit les blocs en autant de textes qu'il en faut, sans couper un bloc. */
export function paginate(blocks: readonly string[]): string[] {
	const pages: string[] = [];
	for (const block of blocks) {
		const last = pages.at(-1);
		const joined = last === undefined ? block : `${last}\n\n${block}`;
		if (last === undefined || joined.length > MAX_LENGTH) {
			pages.push(block);
		} else {
			pages[pages.length - 1] = joined;
		}
	}
	return pages;
}
