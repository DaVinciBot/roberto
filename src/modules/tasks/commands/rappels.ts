/* `/rappels bureau` et `/rappels moi` : sans option, les réglages ; sinon, leur changement. */

import {
	MessageFlags,
	type ChatInputCommandInteraction,
	type SlashCommandBuilder,
	type SlashCommandSubcommandBuilder
} from 'discord.js';
import type { AuditLog } from '../../../core/audit.js';
import type { Translate, TranslationKey } from '../../../core/i18n.js';
import {
	defineCommand,
	type CommandDefinition,
	type InteractionContext
} from '../../../discord/definitions.js';
import { replyPrivately } from '../../../discord/replies.js';
import type { Accounts } from '../accounts.js';
import { DESTINATIONS, effectiveSettings, type MemberSettings } from '../domain/settings.js';
import { parseDaysBefore, parseWeekdays } from '../domain/settingsInput.js';
import type { TasksRepository } from '../repository.js';
import { bureauView, memberView } from '../views/settings.js';

interface RappelsDeps {
	readonly settings: TasksRepository['settings'];
	readonly accounts: Pick<Accounts, 'notionIdOf'>;
	readonly audit: AuditLog;
	/** Les réglages personnels d'une personne ont pu changer. */
	readonly changed: (discordId: string) => void;
}

function addOptions(sub: SlashCommandSubcommandBuilder, t: Translate): void {
	sub
		.addBooleanOption((o) => o.setName('actif').setDescription(t('tasks:rappels.option.actif')))
		.addIntegerOption((o) =>
			o
				.setName('heure')
				.setDescription(t('tasks:rappels.option.heure'))
				.setMinValue(0)
				.setMaxValue(23)
		)
		.addStringOption((o) => o.setName('avant').setDescription(t('tasks:rappels.option.avant')))
		.addStringOption((o) => o.setName('retard').setDescription(t('tasks:rappels.option.retard')))
		.addStringOption((o) =>
			o
				.setName('destination')
				.setDescription(t('tasks:rappels.option.destination'))
				.addChoices(
					DESTINATIONS.map((value) => ({
						name: t(`tasks:rappels.choice.${value}`),
						value
					}))
				)
		)
		.addBooleanOption((o) =>
			o.setName('assignation').setDescription(t('tasks:rappels.option.assignation'))
		);
}

function build(builder: SlashCommandBuilder, t: Translate): void {
	builder
		.addSubcommand((sub) => {
			addOptions(sub.setName('bureau').setDescription(t('tasks:rappels.bureau')), t);
			return sub;
		})
		.addSubcommand((sub) => {
			addOptions(sub.setName('moi').setDescription(t('tasks:rappels.moi')), t);
			return sub.addBooleanOption((o) =>
				o.setName('reinitialiser').setDescription(t('tasks:rappels.option.reinitialiser'))
			);
		});
}

/** Les réglages donnés, ou le texte du premier refus. */
function read({
	options
}: ChatInputCommandInteraction): { patch: MemberSettings } | { refused: TranslationKey } {
	const enabled = options.getBoolean('actif');
	const hour = options.getInteger('heure');
	const before = options.getString('avant');
	const late = options.getString('retard');
	const destination = DESTINATIONS.find((one) => one === options.getString('destination'));
	const notice = options.getBoolean('assignation');
	const daysBefore = before === null ? undefined : parseDaysBefore(before);
	const overdueWeekdays = late === null ? undefined : parseWeekdays(late);
	if (hour !== null && !(Number.isInteger(hour) && hour >= 0 && hour <= 23)) {
		return { refused: 'tasks:rappels.badHour' };
	}
	if (before !== null && !daysBefore) {
		return { refused: 'tasks:rappels.badDays' };
	}
	if (late !== null && !overdueWeekdays) {
		return { refused: 'tasks:rappels.badWeekdays' };
	}
	return {
		patch: {
			...(enabled !== null && { enabled }),
			...(hour !== null && { hour }),
			...(daysBefore && { daysBefore }),
			...(overdueWeekdays && { overdueWeekdays }),
			...(destination && { destination }),
			...(notice !== null && { assignmentNotice: notice })
		}
	};
}

/** Une écriture des réglages à la fois : deux changements ne s'écrasent pas. */
function createSaver({ audit }: RappelsDeps) {
	let last: Promise<unknown> = Promise.resolve();
	return async (
		entry: { actorId: string; target: string; fields: string[] },
		write: () => Promise<void>
	): Promise<void> => {
		const { actorId, target, fields } = entry;
		const recorded = { actorId, target, action: 'reminders.settings', details: { fields } };
		const result = last.then(write);
		last = result.catch(() => undefined);
		try {
			await result;
		} catch (error) {
			await audit.record({ ...recorded, result: 'failure' });
			throw error;
		}
		await audit.record({ ...recorded, result: 'success' });
	};
}

type Save = ReturnType<typeof createSaver>;

async function bureau(
	{ settings }: RappelsDeps,
	save: Save,
	{ actorId, patch, t }: { actorId: string; patch: MemberSettings; t: Translate }
): Promise<string> {
	const fields = Object.keys(patch);
	if (fields.length === 0) {
		return bureauView(await settings.bureau(), t);
	}
	await save({ actorId, target: 'bureau', fields }, async () => {
		await settings.saveBureau({ ...(await settings.bureau()), ...patch });
	});
	return `${t('tasks:rappels.saved')}\n\n${bureauView(await settings.bureau(), t)}`;
}

async function mine(
	{ settings, accounts, changed }: RappelsDeps,
	save: Save,
	given: { actorId: string; patch: MemberSettings; reset: boolean; t: Translate }
): Promise<string> {
	const { actorId, patch, reset, t } = given;
	if (accounts.notionIdOf(actorId) === undefined) {
		return t('tasks:rappels.unlinked');
	}
	const fields = [...(reset ? ['reset'] : []), ...Object.keys(patch)];
	if (fields.length > 0) {
		await save({ actorId, target: actorId, fields }, async () => {
			const own = { ...(reset ? {} : await settings.member(actorId)), ...patch };
			await settings.saveMember(actorId, Object.keys(own).length > 0 ? own : null);
		}).finally(() => {
			// Même après un échec : la réponse a pu se perdre après l'écriture.
			changed(actorId);
		});
	}
	const own = (await settings.member(actorId)) ?? {};
	const common = await settings.bureau();
	const view = memberView(effectiveSettings(common, own), { bureau: common, own }, t);
	return fields.length > 0 ? `${t('tasks:rappels.saved')}\n\n${view}` : view;
}

async function execute(
	deps: RappelsDeps,
	save: Save,
	interaction: ChatInputCommandInteraction,
	{ t }: InteractionContext
): Promise<void> {
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	const given = read(interaction);
	if ('refused' in given) {
		await replyPrivately(interaction, t(given.refused));
		return;
	}
	const actorId = interaction.user.id;
	const { patch } = given;
	const answer =
		interaction.options.getSubcommand() === 'bureau'
			? await bureau(deps, save, { actorId, patch, t })
			: await mine(deps, save, {
					actorId,
					patch,
					reset: interaction.options.getBoolean('reinitialiser') ?? false,
					t
				});
	await replyPrivately(interaction, answer);
}

export function createRappelsCommand(deps: RappelsDeps): CommandDefinition {
	const save = createSaver(deps);
	return defineCommand({
		kind: 'slash',
		name: 'rappels',
		description: 'Règle les rappels de tâches, pour le bureau ou pour soi',
		descriptionKey: 'tasks:rappels.description',
		access: { anyOf: ['bureau'] },
		botPermissions: {},
		intents: {},
		build,
		execute: (interaction, ctx) => execute(deps, save, interaction, ctx)
	});
}
