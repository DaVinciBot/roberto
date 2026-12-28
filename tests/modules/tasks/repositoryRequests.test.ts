import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSupabase } from '../../../src/adapters/supabase/client.js';
import { DataError, TransientError } from '../../../src/core/errors.js';
import { DEFAULT_SETTINGS } from '../../../src/modules/tasks/domain/settings.js';
import {
	createTasksRepository,
	type TasksRepository
} from '../../../src/modules/tasks/repository.js';
import { answering, recordingFetch, SUPABASE, type Answer } from '../../adapters/support.js';

/** Répond dans l'ordre ; la dernière réponse sert ensuite à toutes les requêtes. */
function sequence(...answers: Answer[]): Answer {
	let next = 0;
	return (signal) => {
		const answer = answers[Math.min(next, answers.length - 1)] ?? answering(500);
		next += 1;
		return answer(signal);
	};
}

function setup(...answers: Answer[]) {
	const { fetch, requests } = recordingFetch(sequence(...answers));
	vi.stubGlobal('fetch', fetch);
	const repository = createTasksRepository(createSupabase(SUPABASE));
	const sent = () =>
		requests.map(
			({ method, url }) => `${String(method)} ${url.pathname.slice('/rest/v1/'.length)}`
		);
	return { repository, requests, sent };
}

const rows = (...data: unknown[]) => answering(200, data);
const refusal = (status: number, code: string) =>
	answering(status, { code, message: 'refus Alice', details: 'Alice', hint: 'Alice' });

afterEach(() => {
	vi.unstubAllGlobals();
});

type Call = (repository: TasksRepository) => Promise<unknown>;

const CALLS: [string, Call][] = [
	['accounts.list', (r) => r.accounts.list()],
	['accounts.link', (r) => r.accounts.link({ discordId: '1', notionId: 'n' })],
	['accounts.unlink', (r) => r.accounts.unlink('1')],
	['accounts.markLeft', (r) => r.accounts.markLeft('1', '2026-01-01')],
	['accounts.markLeft null', (r) => r.accounts.markLeft('1', null)],
	['accounts.purgeLeftBefore', (r) => r.accounts.purgeLeftBefore('2026-01-01')],
	['boards.list', (r) => r.boards.list()],
	['boards.save', (r) => r.boards.save({ poleId: 'p', channelId: '2', messageId: '3' })],
	['boards.remove', (r) => r.boards.remove('p')],
	['settings.bureau', (r) => r.settings.bureau()],
	['settings.saveBureau', (r) => r.settings.saveBureau(DEFAULT_SETTINGS)],
	['settings.member', (r) => r.settings.member('1')],
	['settings.saveMember', (r) => r.settings.saveMember('1', { hour: 1 })],
	['settings.saveMember null', (r) => r.settings.saveMember('1', null)],
	['settings.purgeOrphans', (r) => r.settings.purgeOrphans()],
	['reminders.wasSent', (r) => r.reminders.wasSent('1', '2026-01-01', 'dm')],
	['reminders.record', (r) => r.reminders.record('1', '2026-01-01', 'dm', 'sent')],
	['reminders.purgeBefore', (r) => r.reminders.purgeBefore('2026-01-01')],
	['dmFailures.claimNotice', (r) => r.dmFailures.claimNotice('1')],
	['dmFailures.clear', (r) => r.dmFailures.clear('1')],
	['completions.seen', (r) => r.completions.seen('page', '2026-01-01')],
	['completions.forget', (r) => r.completions.forget('page')],
	['completions.dueBefore', (r) => r.completions.dueBefore('2026-01-01')]
];

describe.each(CALLS)('%s', (_, call) => {
	it('lève une erreur définitive sur un refus, sans reprendre de valeur', async () => {
		const { repository } = setup(refusal(403, '42501'));

		const failure: unknown = await call(repository).catch((error: unknown) => error);

		expect(failure).toBeInstanceOf(DataError);
		expect(failure).toMatchObject({ code: '42501' });
		expect(`${String(failure)} ${JSON.stringify(failure)}`).not.toContain('Alice');
	});

	it('lève une panne passagère sur un statut 500', async () => {
		const { repository } = setup(refusal(500, 'XX000'));

		await expect(call(repository)).rejects.toBeInstanceOf(TransientError);
	});

	// postgrest-js change un 404 à corps vide en succès de statut 204.
	it('ne prend pas un 404 à corps vide pour un succès', async () => {
		const { repository } = setup(answering(404));

		await expect(call(repository)).rejects.toBeInstanceOf(DataError);
	});
});

describe('choix des requêtes', () => {
	it('associe par un seul ajout, sans lecture préalable ni remplacement', async () => {
		const { repository, requests, sent } = setup(answering(201));

		await repository.accounts.link({ discordId: '1', notionId: 'n' });

		expect(sent()).toStrictEqual(['POST notion_accounts']);
		expect(requests[0]?.url.search).toBe('');
		expect(requests[0]?.headers.get('prefer') ?? '').not.toContain('resolution');
		expect(requests[0]?.headers.get('content-profile')).toBe('roberto');
	});

	it("tient une violation d'unicité pour une association existante", async () => {
		const { repository } = setup(refusal(409, '23505'));

		await expect(repository.accounts.link({ discordId: '1', notionId: 'n' })).resolves.toBe(
			'alreadyLinked'
		);
	});

	it('réclame la notification par une mise à jour conditionnelle', async () => {
		const { repository, requests, sent } = setup(answering(201, []), rows({ discord_id: '1' }));

		await expect(repository.dmFailures.claimNotice('1')).resolves.toBe(true);

		expect(sent()).toStrictEqual(['POST member_settings', 'PATCH member_settings']);
		expect(requests[0]?.headers.get('prefer')).toContain('resolution=ignore-duplicates');
		expect(requests[0]?.body).toStrictEqual({ discord_id: '1' });
		expect(requests[1]?.url.searchParams.get('dm_failure_noticed')).toBe('eq.false');
	});

	it('garde la première date de fin vue', async () => {
		const { repository, requests } = setup(answering(201, []));

		await repository.completions.seen('page', '2026-01-01');

		expect(requests[0]?.headers.get('prefer')).toContain('resolution=ignore-duplicates');
		expect(requests[0]?.url.searchParams.get('on_conflict')).toBe('page_id');
	});

	it('ne touche pas au drapeau de notification en enregistrant des réglages', async () => {
		const { repository, requests } = setup(answering(201, []));

		await repository.settings.saveMember('1', { hour: 7 });

		expect(requests[0]?.body).toStrictEqual({
			discord_id: '1',
			enabled: null,
			hour: 7,
			days_before: null,
			overdue_weekdays: null,
			destination: null,
			assignment_notice: null
		});
	});

	it('refuse une destination inconnue lue en base', async () => {
		const { repository } = setup(rows({ destination: 'courriel' }));

		await expect(repository.settings.member('1')).rejects.toBeInstanceOf(DataError);
		await expect(repository.settings.member('1')).rejects.toMatchObject({
			code: 'unknown_destination'
		});
	});
});

describe('pagination', () => {
	it("lit page après page, à partir de la dernière clé, jusqu'à une page vide", async () => {
		const { repository, requests } = setup(
			rows({ page_id: 'a' }, { page_id: 'b' }),
			rows({ page_id: 'c' }),
			rows()
		);

		await expect(repository.completions.dueBefore('2026-01-01')).resolves.toStrictEqual([
			'a',
			'b',
			'c'
		]);

		expect(requests.map(({ url }) => url.searchParams.get('page_id'))).toStrictEqual([
			null,
			'gt.b',
			'gt.c'
		]);
		expect(requests[0]?.url.searchParams.get('order')).toBe('page_id.asc');
		expect(requests[0]?.url.searchParams.get('limit')).toBe('1000');
	});
});

describe.each([
	['accounts.list', 'discord_id', (r: TasksRepository) => r.accounts.list()],
	['boards.list', 'pole_id', (r: TasksRepository) => r.boards.list()],
	[
		'completions.dueBefore',
		'page_id',
		(r: TasksRepository) => r.completions.dueBefore('2026-01-01')
	]
])('%s', (_, key, list) => {
	it('lit la page suivante après la dernière clé', async () => {
		const { repository, requests } = setup(rows({ [key]: 'a' }), rows({ [key]: 'b' }), rows());

		await expect(list(repository)).resolves.toHaveLength(2);

		expect(requests.map(({ url }) => url.searchParams.get(key))).toStrictEqual([
			null,
			'gt.a',
			'gt.b'
		]);
	});
});

describe('dissociation', () => {
	it('efface les réglages avant le compte, que seul le résultat regarde', async () => {
		const { repository, sent } = setup(rows({ discord_id: '1' }), rows());

		await expect(repository.accounts.unlink('1')).resolves.toBe(false);

		expect(sent()).toStrictEqual(['DELETE member_settings', 'DELETE notion_accounts']);
	});

	it('garde le compte si les réglages ne sont pas effacés', async () => {
		const { repository, sent } = setup(refusal(500, 'XX000'));

		await expect(repository.accounts.unlink('1')).rejects.toBeInstanceOf(TransientError);

		expect(sent()).toStrictEqual(['DELETE member_settings']);
	});
});

describe('réglages sans compte', () => {
	it('lit les réglages avant les comptes, puis efface les seuls sans compte', async () => {
		const settings = rows({ discord_id: '1' }, { discord_id: '2' });
		const accounts = rows({ discord_id: '2', notion_id: 'n' });
		const { repository, requests, sent } = setup(settings, rows(), accounts, rows(), settings);

		await repository.settings.purgeOrphans();

		// Dans l'autre ordre, les réglages d'un compte associé entre-temps partiraient.
		expect(sent()).toStrictEqual([
			'GET member_settings',
			'GET member_settings',
			'GET notion_accounts',
			'GET notion_accounts',
			'DELETE member_settings'
		]);
		expect(requests.at(-1)?.url.searchParams.get('discord_id')).toBe('in.(1)');
	});
});

describe('purge des partis', () => {
	const gone = rows({ discord_id: '1' }, { discord_id: '2' });

	it('efface le compte en dernier', async () => {
		const { repository, requests, sent } = setup(gone, rows(), rows(), rows(), gone);

		await expect(repository.accounts.purgeLeftBefore('2026-01-01')).resolves.toBe(2);

		expect(sent()).toStrictEqual([
			'GET notion_accounts',
			'GET notion_accounts',
			'DELETE sent_reminders',
			'DELETE member_settings',
			'DELETE notion_accounts'
		]);
		// Un retour arrivé entre-temps garde son compte.
		expect(requests.at(-1)?.url.searchParams.get('left_on')).toBe('lt.2026-01-01');
	});

	it('garde le compte si un effacement échoue, pour que le passage suivant finisse', async () => {
		const { repository, sent } = setup(gone, rows(), rows(), refusal(500, 'XX000'));

		await expect(repository.accounts.purgeLeftBefore('2026-01-01')).rejects.toBeInstanceOf(
			TransientError
		);

		expect(sent()).not.toContain('DELETE notion_accounts');
	});

	it('découpe les effacements pour garder des adresses courtes', async () => {
		const many = rows(...Array.from({ length: 150 }, (_, i) => ({ discord_id: String(i) })));
		const { repository, requests, sent } = setup(many, rows(), rows());

		await repository.accounts.purgeLeftBefore('2026-01-01');

		expect(sent().filter((line) => line === 'DELETE sent_reminders')).toHaveLength(2);
		const filter = requests[2]?.url.searchParams.get('discord_id') ?? '';
		expect(filter.split(',')).toHaveLength(100);
	});

	it("n'envoie aucun effacement pour un compte épargné", async () => {
		const { repository, requests } = setup(gone, rows(), rows(), rows(), rows());

		await repository.accounts.purgeLeftBefore('2026-01-01', ['1']);

		const filters = requests.slice(2).map(({ url }) => url.searchParams.get('discord_id'));
		expect(filters).toStrictEqual(['in.(2)', 'in.(2)', 'in.(2)']);
	});

	it('ne supprime rien sans parti', async () => {
		const { repository, sent } = setup(rows());

		await expect(repository.accounts.purgeLeftBefore('2026-01-01')).resolves.toBe(0);
		expect(sent()).toStrictEqual(['GET notion_accounts']);
	});
});
