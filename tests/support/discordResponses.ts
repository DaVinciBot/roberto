/* Les réponses d'une fausse interaction, avec les refus de discord.js. */

import {
	MessageFlags,
	type InteractionDeferReplyOptions,
	type InteractionReplyOptions,
	type ModalBuilder
} from 'discord.js';
import { vi } from 'vitest';

/** Erreur à la manière de Discord : un code, et un message à ne jamais recopier. */
export function discordError(code: number): Error {
	return Object.assign(new Error("Erreur de l'API Discord"), { name: 'DiscordAPIError', code });
}

/** Ce que les membres voient d'une réponse. */
export interface SentMessage {
	readonly content: string | undefined;
	readonly private: boolean;
}

/** Réponses d'une interaction : comme Discord, elle ne se prend en charge qu'une fois. */
export function fakeResponses() {
	const state = {
		replied: false,
		deferred: false,
		responded: false,
		ephemeral: null as boolean | null
	};
	const sent: SentMessage[] = [];
	/** Visibilité de l'attente affichée par `deferReply`, tant que rien ne l'a remplacée. */
	let placeholder: { private: boolean } | undefined;
	const acknowledge = (change: Partial<typeof state>): Promise<void> => {
		if (state.replied || state.deferred || state.responded) {
			return Promise.reject(discordError(40060));
		}
		Object.assign(state, change);
		return Promise.resolve();
	};
	/** Comme discord.js : sans première réponse, rien à compléter ni à modifier. */
	const acknowledged = (): Promise<void> =>
		state.replied || state.deferred ? Promise.resolve() : Promise.reject(discordError(10062));
	const record = ({ content, flags }: InteractionReplyOptions, inherited = placeholder) => {
		sent.push({ content, private: inherited?.private ?? flags === MessageFlags.Ephemeral });
	};
	return {
		state,
		sent,
		reply: vi.fn(async (message: InteractionReplyOptions) => {
			await acknowledge({ replied: true });
			record(message);
		}),
		deferReply: vi.fn(async (options?: InteractionDeferReplyOptions) => {
			const hidden = options?.flags === MessageFlags.Ephemeral;
			await acknowledge({ deferred: true, ephemeral: hidden });
			placeholder = { private: hidden };
		}),
		respond: vi.fn((_choices: unknown) => acknowledge({ responded: true })),
		/** Le premier après `deferReply` remplace l'attente : Discord ignore alors `Ephemeral`. */
		followUp: vi.fn(async (message: InteractionReplyOptions) => {
			await acknowledged();
			record(message);
			placeholder = undefined;
			state.replied = true;
		}),
		editReply: vi.fn(async (_message: unknown) => {
			await acknowledged();
			placeholder = undefined;
			state.replied = true;
		}),
		/** Un formulaire ne peut être que la première réponse. */
		showModal: vi.fn((_modal: ModalBuilder) => acknowledge({ replied: true })),
		deleteReply: vi.fn(() => {
			placeholder = undefined;
			return Promise.resolve();
		}),
		/** Réponses qui modifient le message du composant : elles n'existent que pour lui. */
		componentOnly: {
			deferUpdate: vi.fn(() => acknowledge({ deferred: true })),
			update: vi.fn((_message: unknown) => acknowledge({ replied: true }))
		}
	};
}
