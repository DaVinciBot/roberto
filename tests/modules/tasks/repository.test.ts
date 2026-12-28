import { describe } from 'vitest';
import { createSupabase, type RobertoClient } from '../../../src/adapters/supabase/client.js';
import { createTasksRepository } from '../../../src/modules/tasks/repository.js';
import { createMemoryRepository } from '../../support/memoryRepository.js';
import { repositoryContract } from '../../support/repositoryContract.js';

const url = process.env.SUPABASE_TEST_URL;
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);

/** Les essais effacent tout : jamais ailleurs que sur une base de la machine. */
function localClient(address: string): RobertoClient {
	const serviceRoleKey = process.env.SUPABASE_TEST_KEY;
	if (serviceRoleKey === undefined || !LOCAL_HOSTS.has(new URL(address).hostname)) {
		throw new Error('SUPABASE_TEST_URL doit être locale, avec SUPABASE_TEST_KEY');
	}
	return createSupabase({ url: address, serviceRoleKey });
}

async function empty(client: RobertoClient): Promise<void> {
	const responses = await Promise.all([
		client.from('notion_accounts').delete().not('discord_id', 'is', null),
		client.from('task_boards').delete().not('pole_id', 'is', null),
		client.from('bureau_settings').delete().not('id', 'is', null),
		client.from('member_settings').delete().not('discord_id', 'is', null),
		client.from('sent_reminders').delete().not('discord_id', 'is', null),
		client.from('task_completions').delete().not('page_id', 'is', null)
	]);
	const failed = responses.find((response) => response.status !== 204);
	if (failed) {
		throw new Error(`remise à zéro refusée : ${String(failed.status)}`);
	}
}

describe('dépôt en mémoire', () => {
	repositoryContract(() => Promise.resolve(createMemoryRepository()));
});

describe.skipIf(url === undefined)('dépôt sur la base locale', () => {
	repositoryContract(async () => {
		const client = localClient(url ?? '');
		await empty(client);
		return createTasksRepository(client);
	});
});
