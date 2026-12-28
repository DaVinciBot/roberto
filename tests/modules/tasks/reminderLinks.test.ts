import { describe, expect, it } from 'vitest';
import { adaTask, createRemindersHarness } from '../../support/remindersHarness.js';

async function sent(url: string, title = 'Titre') {
	const h = await createRemindersHarness({ tasks: [adaTask('a', { url, title })] });
	await h.tickAt('2026-12-28T08:00:00Z');
	return h.dm().messages[0]?.text ?? '';
}

describe('liens des rappels', () => {
	it.each(['https://www.notion.so/a', 'https://notion.com/a', 'https://x.notion.so/a?b=1'])(
		'lie %s',
		async (url) => {
			await expect(sent(url)).resolves.toContain(`• [Titre](${url}) · aujourd'hui`);
		}
	);

	it.each([
		'javascript:alert(1)',
		'http://www.notion.so/a',
		'https://notion.so.evil.example/a',
		'https://www.notion.so@evil.example/a',
		'https://www.notion.so/a) [clic](https://evil.example',
		'https://www.notion.so/a b',
		'pas une adresse'
	])('montre le titre seul pour %s', async (url) => {
		const text = await sent(url);

		expect(text).toContain("• Titre · aujourd'hui");
		expect(text).not.toContain('](');
		expect(text).not.toContain('evil');
	});

	it("n'ouvre aucun lien depuis un titre", async () => {
		const title = '[clic](https://evil.example) (voir) http://autre.example';

		const text = await sent('https://www.notion.so/a', title);

		expect(text.match(/(?<!\\)\]\(/g)).toHaveLength(1);
		expect(text).not.toMatch(/https?:\/\/(evil|autre)/);
		expect(text).toContain('\\[clic\\]\\(https:\u200b//evil.example\\) \\(voir\\)');
	});
});
