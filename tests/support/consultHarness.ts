/* La consultation et la modification des tâches, atteintes par le vrai routeur. */

import { ACTOR, BOARD_CHANNEL, createCreateHarness, type CreateOptions } from './createHarness.js';
import { fakeInteraction } from './discord.js';
import { settle } from './memoryStore.js';

export const ME = { discordId: ACTOR, notionId: 'notion-me' };
export const NOTION_URL = 'https://www.notion.so/';

export interface ListOptions {
	readonly personne?: string;
	readonly pole?: string;
	readonly statut?: string;
	readonly enRetard?: boolean;
}

function listOptions({ personne, pole, statut, enRetard }: ListOptions, typed = '') {
	const strings: Record<string, string | undefined> = { pole, statut };
	return {
		getUser: (name: string) => {
			if (name !== 'personne') {
				throw new TypeError(`option inconnue : ${name}`);
			}
			return personne === undefined ? null : { id: personne };
		},
		getString: (name: string) => {
			if (!(name in strings)) {
				throw new TypeError(`option inconnue : ${name}`);
			}
			return strings[name] ?? null;
		},
		getBoolean: (name: string) => {
			if (name !== 'en-retard') {
				throw new TypeError(`option inconnue : ${name}`);
			}
			return enRetard ?? null;
		},
		// Comme discord.js : la saisie seule, sauf si l'option entière est demandée.
		getFocused: (full?: boolean) => (full ? { name: 'pole', value: typed } : typed)
	};
}

/** `linked: false` : la personne qui agit n'a pas de compte Notion. */
export async function createConsultHarness(
	options: CreateOptions & { readonly linked?: boolean } = {}
) {
	const { linked = true, accounts = [] } = options;
	const harness = await createCreateHarness({
		...options,
		accounts: [...(linked ? [ME] : []), ...accounts]
	});
	harness.store.directory.members.push({ id: ME.notionId, name: 'Moi' });

	async function list(given: ListOptions = {}) {
		const fake = fakeInteraction({
			commandName: 'taches',
			appPermissions: [],
			userId: ACTOR,
			options: listOptions(given)
		});
		Object.assign(fake.interaction, { channelId: BOARD_CHANNEL });
		await harness.route(fake.interaction);
		await settle();
		return fake;
	}

	/** Ce que Notion a reçu à chaque modification. */
	const updates = () =>
		harness.store.calls.filter(({ method }) => method === 'update').map(({ args }) => args[1]);

	async function suggestPole(value: string) {
		const fake = fakeInteraction({
			kind: 'autocomplete',
			commandName: 'taches',
			userId: ACTOR,
			options: listOptions({}, value)
		});
		await harness.route(fake.interaction);
		return fake.respond.mock.calls[0]?.[0];
	}

	return { ...harness, list, updates, suggestPole };
}
