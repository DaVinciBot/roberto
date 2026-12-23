import { describe, expect, it } from 'vitest';
import { inviteUrl } from '../../src/discord/invite.js';
import { moduleWith } from './fixtures.js';

describe('inviteUrl', () => {
	it('demande exactement les permissions déclarées', () => {
		const url = new URL(inviteUrl('123', [moduleWith('ViewChannel', 'SendMessages')]));

		expect(url.origin + url.pathname).toBe('https://discord.com/oauth2/authorize');
		expect(url.searchParams.get('client_id')).toBe('123');
		expect(url.searchParams.get('permissions')).toBe('3072');
		expect(url.searchParams.get('scope')).toBe('bot applications.commands');
	});

	it("ne compte qu'une fois une permission déclarée par plusieurs modules", () => {
		const modules = [moduleWith('ViewChannel'), moduleWith('ViewChannel', 'EmbedLinks')];
		const url = new URL(inviteUrl('123', modules));

		expect(url.searchParams.get('permissions')).toBe(String(1024 + 16384));
	});

	it('demande 0 sans module', () => {
		const url = new URL(inviteUrl('123', []));

		expect(url.searchParams.get('permissions')).toBe('0');
	});
});
