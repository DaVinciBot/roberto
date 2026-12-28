import type { RobertoClient } from '../../../adapters/supabase/client.js';
import type { Day } from '../domain/task.js';
import type { TasksRepository } from '../repository.js';
import { allRows, confirm, PAGE_SIZE, rowsOf, UPSERTED } from './responses.js';

const UNIQUE_VIOLATION = '23505';
/** Des identifiants dans l'adresse : par lots, pour qu'elle reste courte. */
const BATCH_SIZE = 100;

/** Le compte en dernier : si la purge s'arrête en route, le passage suivant la finit. */
async function purgeBatch(client: RobertoClient, ids: string[], day: Day): Promise<number> {
	rowsOf(await client.from('sent_reminders').delete().in('discord_id', ids).select('discord_id'));
	rowsOf(await client.from('member_settings').delete().in('discord_id', ids).select('discord_id'));
	const removed = await client
		.from('notion_accounts')
		.delete()
		.in('discord_id', ids)
		.lt('left_on', day)
		.select('discord_id');
	return rowsOf(removed).length;
}

async function purgeLeftBefore(client: RobertoClient, day: Day): Promise<number> {
	const gone = await allRows(
		(after) => {
			const query = client
				.from('notion_accounts')
				.select('discord_id')
				.lt('left_on', day)
				.order('discord_id')
				.limit(PAGE_SIZE);
			return after === undefined ? query : query.gt('discord_id', after);
		},
		(row) => row.discord_id
	);
	const ids = gone.map((row) => row.discord_id);
	let removed = 0;
	for (let start = 0; start < ids.length; start += BATCH_SIZE) {
		removed += await purgeBatch(client, ids.slice(start, start + BATCH_SIZE), day);
	}
	return removed;
}

async function markLeft(client: RobertoClient, discordId: string, day: Day | null): Promise<void> {
	const update = client
		.from('notion_accounts')
		.update({ left_on: day })
		.eq('discord_id', discordId);
	// Une date déjà notée ne recule pas.
	const query = day === null ? update : update.is('left_on', null);
	rowsOf(await query.select('discord_id'));
}

export function createAccounts(client: RobertoClient): TasksRepository['accounts'] {
	return {
		async list() {
			const rows = await allRows(
				(after) => {
					const query = client
						.from('notion_accounts')
						.select('discord_id, notion_id')
						.order('discord_id')
						.limit(PAGE_SIZE);
					return after === undefined ? query : query.gt('discord_id', after);
				},
				(row) => row.discord_id
			);
			return rows.map((row) => ({ discordId: row.discord_id, notionId: row.notion_id }));
		},
		async link({ discordId, notionId }) {
			// Les contraintes d'unicité tranchent : lire d'abord laisserait passer deux ajouts.
			const response = await client
				.from('notion_accounts')
				.insert({ discord_id: discordId, notion_id: notionId });
			if (response.error?.code === UNIQUE_VIOLATION) {
				return 'alreadyLinked';
			}
			confirm(response, [201]);
			return 'linked';
		},
		async unlink(discordId) {
			// Les réglages vivent autant que le compte, effacé en dernier : un appel
			// interrompu se termine en le répétant.
			rowsOf(
				await client
					.from('member_settings')
					.delete()
					.eq('discord_id', discordId)
					.select('discord_id')
			);
			const removed = await client
				.from('notion_accounts')
				.delete()
				.eq('discord_id', discordId)
				.select('discord_id');
			return rowsOf(removed).length > 0;
		},
		markLeft: (discordId, day) => markLeft(client, discordId, day),
		purgeLeftBefore: (day) => purgeLeftBefore(client, day)
	};
}

export function createBoards(client: RobertoClient): TasksRepository['boards'] {
	return {
		async list() {
			const rows = await allRows(
				(after) => {
					const query = client
						.from('task_boards')
						.select('pole_id, channel_id, message_id')
						.order('pole_id')
						.limit(PAGE_SIZE);
					return after === undefined ? query : query.gt('pole_id', after);
				},
				(row) => row.pole_id
			);
			return rows.map((row) => ({
				poleId: row.pole_id,
				channelId: row.channel_id,
				messageId: row.message_id
			}));
		},
		async save({ poleId, channelId, messageId }) {
			const saved = await client
				.from('task_boards')
				.upsert(
					{ pole_id: poleId, channel_id: channelId, message_id: messageId },
					{ onConflict: 'pole_id' }
				)
				.select('pole_id');
			rowsOf(saved, UPSERTED);
		},
		async remove(poleId) {
			rowsOf(await client.from('task_boards').delete().eq('pole_id', poleId).select('pole_id'));
		}
	};
}
