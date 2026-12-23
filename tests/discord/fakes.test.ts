import { describe, expect, it } from 'vitest';
import { fakeChannel, fakeGuild, GUILD_ID } from '../support/discord.js';

describe('faux salon', () => {
	it('refuse, comme Discord, un envoi sans la permission', async () => {
		const { channel } = fakeChannel({ allow: ['ViewChannel', 'SendMessages'] });

		await expect(channel.send('bonjour')).resolves.toBeUndefined();
		await expect(channel.send({ embeds: [] })).rejects.toMatchObject({ code: 50013 });
		await expect(fakeChannel().channel.send('bonjour')).rejects.toMatchObject({ code: 50013 });
	});

	it('n’est visible que des rôles donnés', () => {
		const { channel } = fakeChannel({ visibleTo: ['2000'] });

		expect(channel.permissionsFor('2000')?.has('ViewChannel')).toBe(true);
		expect(channel.permissionsFor(fakeGuild().roles.everyone).has('ViewChannel')).toBe(false);
		expect(fakeGuild().id).toBe(GUILD_ID);
	});
});
