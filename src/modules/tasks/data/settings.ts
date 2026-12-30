import type { RobertoClient } from '../../../adapters/supabase/client.js';
import { DataError } from '../../../core/errors.js';
import {
	DEFAULT_SETTINGS,
	DESTINATIONS,
	type BureauSettings,
	type Destination,
	type MemberSettings
} from '../domain/settings.js';
import type { TasksRepository } from '../repository.js';
import { allRows, BATCH_SIZE, confirm, PAGE_SIZE, READ, rowsOf, UPSERTED } from './responses.js';

const COLUMNS =
	'enabled, hour, days_before, overdue_weekdays, destination, assignment_notice' as const;

interface SettingsRow {
	enabled: boolean | null;
	hour: number | null;
	days_before: number[] | null;
	overdue_weekdays: number[] | null;
	destination: string | null;
	assignment_notice: boolean | null;
}

function toDestination(value: string): Destination {
	const known = DESTINATIONS.find((destination) => destination === value);
	if (known === undefined) {
		throw new DataError('destination inconnue en base', 'unknown_destination');
	}
	return known;
}

/** Les réglages remplis : une colonne vide ne donne aucune clé. */
function fromRow(row: SettingsRow): MemberSettings {
	return {
		...(row.enabled !== null && { enabled: row.enabled }),
		...(row.hour !== null && { hour: row.hour }),
		...(row.days_before !== null && { daysBefore: row.days_before }),
		...(row.overdue_weekdays !== null && { overdueWeekdays: row.overdue_weekdays }),
		...(row.destination !== null && { destination: toDestination(row.destination) }),
		...(row.assignment_notice !== null && { assignmentNotice: row.assignment_notice })
	};
}

function toColumns(settings: BureauSettings) {
	return {
		enabled: settings.enabled,
		hour: settings.hour,
		days_before: [...settings.daysBefore],
		overdue_weekdays: [...settings.overdueWeekdays],
		destination: settings.destination,
		assignment_notice: settings.assignmentNotice
	};
}

function toNullableColumns(settings: MemberSettings) {
	return {
		enabled: settings.enabled ?? null,
		hour: settings.hour ?? null,
		days_before: settings.daysBefore ? [...settings.daysBefore] : null,
		overdue_weekdays: settings.overdueWeekdays ? [...settings.overdueWeekdays] : null,
		destination: settings.destination ?? null,
		assignment_notice: settings.assignmentNotice ?? null
	};
}

/** `dm_failure_noticed` n'est jamais envoyé : la ligne garde le sien. */
async function saveMember(
	client: RobertoClient,
	discordId: string,
	settings: MemberSettings | null
): Promise<void> {
	const table = client.from('member_settings');
	if (settings === null) {
		rowsOf(
			await table.update(toNullableColumns({})).eq('discord_id', discordId).select('discord_id')
		);
		return;
	}
	const saved = await table
		.upsert({ discord_id: discordId, ...toNullableColumns(settings) }, { onConflict: 'discord_id' })
		.select('discord_id');
	rowsOf(saved, UPSERTED);
}

/** Toutes les clés d'une table rangée par `discord_id`. */
async function discordIds(
	client: RobertoClient,
	table: 'member_settings' | 'notion_accounts'
): Promise<string[]> {
	const rows = await allRows(
		(after) => {
			const query = client.from(table).select('discord_id').order('discord_id').limit(PAGE_SIZE);
			return after === undefined ? query : query.gt('discord_id', after);
		},
		(row) => row.discord_id
	);
	return rows.map((row) => row.discord_id);
}

async function purgeOrphans(client: RobertoClient): Promise<number> {
	// Les réglages d'abord : lus après les comptes, ceux d'un compte associé entre les deux
	// lectures passeraient pour orphelins.
	const settled = await discordIds(client, 'member_settings');
	const linked = new Set(await discordIds(client, 'notion_accounts'));
	const orphans = settled.filter((id) => !linked.has(id));
	let removed = 0;
	for (let start = 0; start < orphans.length; start += BATCH_SIZE) {
		const batch = orphans.slice(start, start + BATCH_SIZE);
		const deleted = await client
			.from('member_settings')
			.delete()
			.in('discord_id', batch)
			.select('discord_id');
		removed += rowsOf(deleted).length;
	}
	return removed;
}

export function createSettings(client: RobertoClient): TasksRepository['settings'] {
	return {
		async bureau() {
			const response = await client.from('bureau_settings').select(COLUMNS).maybeSingle();
			confirm(response, READ);
			const row = response.data;
			return row ? { ...DEFAULT_SETTINGS, ...fromRow(row) } : DEFAULT_SETTINGS;
		},
		async saveBureau(settings) {
			const saved = await client
				.from('bureau_settings')
				.upsert({ id: true, ...toColumns(settings) }, { onConflict: 'id' })
				.select('id');
			rowsOf(saved, UPSERTED);
		},
		async member(discordId) {
			const response = await client
				.from('member_settings')
				.select(COLUMNS)
				.eq('discord_id', discordId)
				.maybeSingle();
			confirm(response, READ);
			const own = response.data ? fromRow(response.data) : {};
			return Object.keys(own).length > 0 ? own : undefined;
		},
		saveMember: (discordId, settings) => saveMember(client, discordId, settings),
		purgeOrphans: () => purgeOrphans(client)
	};
}

export function createDmFailures(client: RobertoClient): TasksRepository['dmFailures'] {
	return {
		async claimNotice(discordId) {
			const created = await client
				.from('member_settings')
				.upsert({ discord_id: discordId }, { onConflict: 'discord_id', ignoreDuplicates: true })
				.select('discord_id');
			rowsOf(created, UPSERTED);
			// La condition est revérifiée sous le verrou de la ligne : un seul appel la gagne.
			const claimed = await client
				.from('member_settings')
				.update({ dm_failure_noticed: true })
				.eq('discord_id', discordId)
				.eq('dm_failure_noticed', false)
				.select('discord_id');
			return rowsOf(claimed).length > 0;
		},
		async clear(discordId) {
			const cleared = await client
				.from('member_settings')
				.update({ dm_failure_noticed: false })
				.eq('discord_id', discordId)
				.select('discord_id');
			rowsOf(cleared);
		}
	};
}
