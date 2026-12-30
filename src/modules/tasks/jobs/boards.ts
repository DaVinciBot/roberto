/* L'actualisation quotidienne des tableaux : « en retard » dépend du jour. */

import { defineJob, type JobDefinition } from '../../../discord/definitions.js';
import type { Boards } from '../boards.js';
import type { TaskCache } from '../cache.js';
import { dayOf } from '../domain/dates.js';

interface BoardsJobDeps {
	readonly boards: Pick<Boards, 'refreshAll' | 'retry'>;
	readonly cache: Pick<TaskCache, 'loadedAt'>;
}

export function createBoardsJob({ boards, cache }: BoardsJobDeps): JobDefinition {
	let day: string | undefined;
	let loaded: number | undefined;

	return defineJob({
		name: 'tableaux',
		description:
			'Actualise les tableaux quand le jour change à Paris et après chaque relecture complète, et réessaie ceux en échec.',
		everyMs: 60_000,
		botPermissions: {
			ViewChannel: "Accéder au salon d'un tableau.",
			SendMessages: 'Publier un tableau, et le republier si son message a été supprimé.',
			EmbedLinks: 'Afficher la mise en forme du tableau.'
		},
		intents: { Guilds: 'Retrouver les salons des tableaux.' },
		// Le jour est comparé, pas l'heure : une minute manquée ne fait rien perdre. La
		// relecture complète apporte les noms de pôles changés.
		async run(now) {
			const today = dayOf(now);
			const load = cache.loadedAt?.getTime();
			if (today === day && load === loaded) {
				await boards.retry(now);
				return;
			}
			// La nuit, tout est republié : un tableau supprimé à la main revient.
			const force = day !== undefined && today !== day;
			day = today;
			loaded = load;
			await boards.refreshAll({ force });
		}
	});
}
