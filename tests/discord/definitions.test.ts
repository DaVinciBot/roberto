import type {
	AnySelectMenuInteraction,
	AutocompleteInteraction,
	ButtonInteraction,
	ChatInputCommandInteraction,
	MessageContextMenuCommandInteraction,
	ModalSubmitInteraction
} from 'discord.js';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { ConfigError } from '../../src/core/errors.js';
import {
	defineCommand,
	defineComponent,
	defineJob,
	requiredPermissions
} from '../../src/discord/definitions.js';
import { command, component, job, moduleOf } from './fixtures.js';

describe('defineCommand, defineComponent, defineJob', () => {
	it('rend la définition telle quelle quand elle est valide', () => {
		expect(defineCommand(command)).toBe(command);
		expect(defineComponent(component)).toBe(component);
		expect(defineJob(job)).toBe(job);
	});

	it('refuse une raison vide', () => {
		const define = (): unknown =>
			defineCommand({ ...command, botPermissions: { ViewChannel: ' ' } });

		expect(define).toThrow(ConfigError);
		expect(define).toThrow(/ViewChannel/);
	});

	it("refuse une raison d'intent vide", () => {
		expect(() => defineJob({ ...job, intents: { Guilds: '' } })).toThrow(/Guilds/);
		expect(() => defineComponent({ ...component, intents: { Guilds: '\n' } })).toThrow(/Guilds/);
	});

	it('refuse une description vide', () => {
		expect(() => defineCommand({ ...command, description: ' ' })).toThrow(/clear.*description/);
		expect(() => defineComponent({ ...component, description: '' })).toThrow(ConfigError);
		expect(() => defineJob({ ...job, description: '' })).toThrow(ConfigError);
	});

	it('refuse une action contenant le séparateur des identifiants', () => {
		expect(() => defineComponent({ ...component, action: 'confirm:all' })).toThrow(ConfigError);
		expect(() => defineComponent({ ...component, action: 'confirm:all' })).toThrow(/confirm:all/);
	});

	it('ne compile pas avec une permission inconnue du catalogue', () => {
		const defined = defineCommand({
			...command,
			// @ts-expect-error Administrator ne figure pas au catalogue
			botPermissions: { Administrator: 'Tout faire' }
		});

		expect(defined.name).toBe('clear');
	});

	it("donne à chaque sorte de commande son type d'interaction", () => {
		defineCommand({
			...command,
			kind: 'slash',
			build: (builder, t) => {
				builder.setDescription(t('core:error.unavailable'));
			},
			execute(interaction) {
				expectTypeOf(interaction).toEqualTypeOf<ChatInputCommandInteraction>();
				return Promise.resolve();
			},
			autocomplete(interaction) {
				expectTypeOf(interaction).toEqualTypeOf<AutocompleteInteraction>();
				return Promise.resolve();
			}
		});
		const message = defineCommand({
			...command,
			kind: 'message',
			execute(interaction) {
				expectTypeOf(interaction).toEqualTypeOf<MessageContextMenuCommandInteraction>();
				return Promise.resolve();
			}
		});

		expect(message.kind).toBe('message');
	});

	it("donne à chaque sorte de composant son type d'interaction", () => {
		defineComponent({
			...component,
			kind: 'button',
			execute(interaction, argument) {
				expectTypeOf(interaction).toEqualTypeOf<ButtonInteraction>();
				expectTypeOf(argument).toEqualTypeOf<string>();
				return Promise.resolve();
			}
		});
		defineComponent({
			...component,
			kind: 'menu',
			execute(interaction) {
				expectTypeOf(interaction).toEqualTypeOf<AnySelectMenuInteraction>();
				return Promise.resolve();
			}
		});
		const modal = defineComponent({
			...component,
			kind: 'modal',
			execute(interaction) {
				expectTypeOf(interaction).toEqualTypeOf<ModalSubmitInteraction>();
				return Promise.resolve();
			}
		});

		expect(modal.kind).toBe('modal');
	});
});

describe('requiredPermissions', () => {
	it('réunit les permissions de tous les modules, avec chaque raison', () => {
		const menage = moduleOf({
			commands: [{ ...command, botPermissions: { ViewChannel: 'Voir le salon' } }],
			components: [{ ...component, botPermissions: { SendMessages: 'Confirmer' } }]
		});
		const rappels = moduleOf({
			name: 'rappels',
			jobs: [{ ...job, name: 'relance', botPermissions: { SendMessages: 'Relancer' } }]
		});

		expect(requiredPermissions([menage, rappels])).toEqual(
			new Map([
				['ViewChannel', [{ feature: 'menage / clear', reason: 'Voir le salon' }]],
				[
					'SendMessages',
					[
						{ feature: 'menage / confirm', reason: 'Confirmer' },
						{ feature: 'rappels / relance', reason: 'Relancer' }
					]
				]
			])
		);
	});

	it("suit l'ordre du catalogue, pas celui des déclarations", () => {
		const module = moduleOf({
			commands: [{ ...command, botPermissions: { SendMessages: 'Confirmer' } }],
			components: [{ ...component, botPermissions: { ViewChannel: 'Voir le salon' } }]
		});

		expect([...requiredPermissions([module]).keys()]).toEqual(['ViewChannel', 'SendMessages']);
	});

	it('ne demande rien sans module', () => {
		expect(requiredPermissions([]).size).toBe(0);
	});
});
