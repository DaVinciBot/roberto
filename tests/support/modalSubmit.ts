/*
 * Un vrai `ModalSubmitInteraction` de discord.js, bâti depuis une charge utile de la forme
 * de l'API : ce que le code lit est ce que la bibliothèque en tire.
 */

import { Client, ComponentType, ModalSubmitInteraction, type ModalBuilder } from 'discord.js';

/** Saisies par identifiant de champ ; un champ non cité renvoie sa valeur préremplie. */
export type Answers = Readonly<Record<string, string | readonly string[]>>;

interface SentComponent {
	readonly type: ComponentType;
	readonly custom_id: string;
	readonly value?: string;
	readonly default_values?: readonly { readonly id: string }[];
	readonly options?: readonly { readonly value: string; readonly default?: boolean }[];
}

interface SentModal {
	readonly custom_id: string;
	readonly components: readonly { readonly component: SentComponent }[];
}

/** Ce que Discord renvoie pour un champ : une chaîne pour un texte, une liste sinon. */
function answerOf(sent: SentComponent, given: Answers[string] | undefined): object {
	const { type, custom_id } = sent;
	if (type === ComponentType.TextInput) {
		return { type, custom_id, value: given ?? sent.value ?? '' };
	}
	const prefilled =
		sent.default_values?.map(({ id }) => id) ??
		sent.options?.filter((option) => option.default).map(({ value }) => value) ??
		[];
	return { type, custom_id, values: given ?? prefilled };
}

function resolvedUsers(components: readonly object[]): object {
	const ids = components.flatMap((component) =>
		'type' in component && component.type === ComponentType.UserSelect && 'values' in component
			? (component.values as string[])
			: []
	);
	const users = ids.map((id) => [id, { id, username: 'membre', discriminator: '0', avatar: null }]);
	return ids.length === 0 ? {} : { resolved: { users: Object.fromEntries(users) } };
}

export function submitModal(modal: ModalBuilder, answers: Answers = {}): ModalSubmitInteraction {
	const sent = modal.toJSON() as unknown as SentModal;
	/* Le champ des pôles peut porter une suite après « : » : les saisies le nomment sans elle. */
	const nameOf = ({ custom_id }: SentComponent) => custom_id.split(':')[0] ?? custom_id;
	const names = new Set(sent.components.map(({ component }) => nameOf(component)));
	const unknown = Object.keys(answers).filter((key) => !names.has(key));
	if (unknown.length > 0) {
		throw new Error(`saisie sans champ : ${unknown.join(', ')}`);
	}
	const components = sent.components.map(({ component }) =>
		answerOf(component, answers[nameOf(component)])
	);
	const payload = {
		id: '3000',
		application_id: '7000',
		type: 5,
		token: 'jeton-de-test',
		version: 1,
		channel_id: '5000',
		locale: 'fr',
		entitlements: [],
		authorizing_integration_owners: {},
		app_permissions: '0',
		user: { id: '4000', username: 'auteur', discriminator: '0', avatar: null },
		data: {
			custom_id: sent.custom_id,
			components: components.map((component, index) => ({
				type: ComponentType.Label,
				id: index * 2 + 1,
				component: { id: index * 2 + 2, ...component }
			})),
			...resolvedUsers(components)
		}
	};
	const Submit = ModalSubmitInteraction as unknown as new (
		client: Client,
		data: object
	) => ModalSubmitInteraction;
	return new Submit(new Client({ intents: [] }), payload);
}
