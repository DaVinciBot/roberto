import type { RobertoClient } from '../../../adapters/supabase/client.js';
import type { TasksRepository } from '../repository.js';
import { allRows, PAGE_SIZE, rowsOf, UPSERTED } from './responses.js';

export function createReminders(client: RobertoClient): TasksRepository['reminders'] {
	return {
		async wasSent(discordId, day, destination) {
			const found = await client
				.from('sent_reminders')
				.select('result')
				.eq('discord_id', discordId)
				.eq('day', day)
				.eq('destination', destination)
				.eq('result', 'sent');
			return rowsOf(found).length > 0;
		},
		async record(discordId, day, destination, result) {
			const saved = await client
				.from('sent_reminders')
				.upsert(
					{ discord_id: discordId, day, destination, result },
					{ onConflict: 'discord_id,day,destination' }
				)
				.select('result');
			rowsOf(saved, UPSERTED);
		},
		async purgeBefore(day) {
			rowsOf(await client.from('sent_reminders').delete().lt('day', day).select('day'));
		}
	};
}

export function createCompletions(client: RobertoClient): TasksRepository['completions'] {
	return {
		async seen(taskId, day) {
			const saved = await client
				.from('task_completions')
				.upsert(
					{ page_id: taskId, done_on: day },
					{ onConflict: 'page_id', ignoreDuplicates: true }
				)
				.select('page_id');
			rowsOf(saved, UPSERTED);
		},
		async forget(taskId) {
			rowsOf(
				await client.from('task_completions').delete().eq('page_id', taskId).select('page_id')
			);
		},
		async dueBefore(day) {
			const rows = await allRows(
				(after) => {
					const query = client
						.from('task_completions')
						.select('page_id')
						.lt('done_on', day)
						.order('page_id')
						.limit(PAGE_SIZE);
					return after === undefined ? query : query.gt('page_id', after);
				},
				(row) => row.page_id
			);
			return rows.map((row) => row.page_id);
		}
	};
}
