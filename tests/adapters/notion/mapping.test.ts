import { describe, expect, it } from 'vitest';
import {
	cut,
	paragraphs,
	toProperties,
	type ParagraphBlock
} from '../../../src/adapters/notion/mapping.js';

const contents = (blocks: ParagraphBlock[]): string[] =>
	blocks.map((block) => block.paragraph.rich_text[0]?.text.content ?? '');

const LINK = 'https://discord.example.test/channels/1/2/3';

describe('paragraphs', () => {
	it('découpe en paragraphes de 2000 au plus, sans rien perdre', () => {
		const text = 'a'.repeat(3000);

		const result = contents(paragraphs(text, undefined));

		expect(result.map((part) => part.length)).toEqual([2000, 1000]);
		expect(result.join('')).toBe(text);
	});

	it('ne coupe pas un caractère en deux', () => {
		const text = `${'a'.repeat(1999)}😀fin`;

		const result = contents(paragraphs(text, undefined));

		expect(result).toEqual(['a'.repeat(1999), '😀fin']);
	});

	it('met le lien du message à la fin, en vrai lien', () => {
		const result = paragraphs('Bonjour', LINK);

		expect(result).toHaveLength(2);
		expect(result.at(-1)).toEqual({
			type: 'paragraph',
			paragraph: { rich_text: [{ type: 'text', text: { content: LINK, link: { url: LINK } } }] }
		});
	});

	it('ne crée rien sans texte ni lien', () => {
		expect(paragraphs(undefined, undefined)).toEqual([]);
		expect(paragraphs('', undefined)).toEqual([]);
	});
});

describe('cut', () => {
	it('coupe à la longueur voulue', () => {
		expect(cut('abcdef', 3)).toBe('abc');
		expect(cut('ab', 3)).toBe('ab');
	});

	it("ne laisse pas la moitié d'un caractère", () => {
		expect(cut('ab😀', 3)).toBe('ab');
	});
});

describe('toProperties', () => {
	it("n'écrit que les champs donnés", () => {
		expect(toProperties({ title: 'Nouveau' })).toEqual({
			Nom: { title: [{ type: 'text', text: { content: 'Nouveau' } }] }
		});
		expect(toProperties({})).toEqual({});
	});

	it("vide l'échéance et la priorité avec null", () => {
		expect(toProperties({ due: null, priority: null })).toEqual({
			Deadline: { date: null },
			Priorité: { select: null }
		});
	});

	it('écrit chaque champ sous son nom Notion', () => {
		const due = { start: '2026-12-28T14:00:00.000+01:00', end: '2026-12-29' };

		expect(
			toProperties({
				status: 'Terminée',
				assigneeIds: ['u1'],
				due,
				priority: 'Haute',
				poleIds: ['p1']
			})
		).toEqual({
			Status: { status: { name: 'Terminée' } },
			Assignés: { people: [{ id: 'u1' }] },
			Deadline: { date: due },
			Priorité: { select: { name: 'Haute' } },
			Project: { relation: [{ id: 'p1' }] }
		});
	});
});
