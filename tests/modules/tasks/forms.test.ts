import { ComponentType, TextInputStyle, type ModalBuilder } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { createI18n } from '../../../src/core/i18n.js';
import type { Draft } from '../../../src/modules/tasks/drafts.js';
import fr from '../../../src/modules/tasks/locales/fr.json' with { type: 'json' };
import { createForm, editForm, readForm } from '../../../src/modules/tasks/views/forms.js';
import { submitModal } from '../../support/modalSubmit.js';

const t = createI18n({ tasks: { fr } }).public;

const KEY = 'abcdefgh12345678';

const draft = (changes: Partial<Draft> = {}): Draft => ({
	title: '',
	assigneeDiscordIds: [],
	dueText: '',
	poleIds: [],
	...changes
});

const poles = (count: number) =>
	Array.from({ length: count }, (_, index) => ({
		id: `p${String(index)}`,
		name: `Pôle ${String(index)}`
	}));

interface Field {
	readonly custom_id: string;
	readonly type: ComponentType;
	readonly value?: string;
	readonly default_values?: unknown[];
	readonly options?: { label: string; value: string }[];
	readonly [property: string]: unknown;
}

/** `toJSON` valide les limites de discord.js. */
function read(modal: ModalBuilder) {
	const json = modal.toJSON() as unknown as {
		custom_id: string;
		title: string;
		components: { type: ComponentType; label: string; description?: string; component: Field }[];
	};
	const labels = new Map(json.components.map((label) => [label.component.custom_id, label]));
	const field = (id: string) => labels.get(id)?.component;
	return { ...json, ids: [...labels.keys()], labels, field };
}

describe('formulaire de création', () => {
	it('a cinq champs, vides et facultatifs sauf le titre', () => {
		const form = read(createForm(KEY, draft(), t));
		expect(form.custom_id).toBe(`tasks:create:${KEY}`);
		expect(form.ids).toEqual(['title', 'description', 'assignees', 'due', 'priority']);
		expect(form.components.every(({ type }) => type === ComponentType.Label)).toBe(true);
		expect(form.field('title')).toMatchObject({
			style: TextInputStyle.Short,
			required: true,
			max_length: 200
		});
		expect(form.field('description')).toMatchObject({
			style: TextInputStyle.Paragraph,
			required: false,
			max_length: 2000
		});
		expect(form.field('assignees')).toMatchObject({
			type: ComponentType.UserSelect,
			required: false,
			min_values: 0,
			max_values: 10
		});
		expect(form.field('assignees')).not.toHaveProperty('default_values');
		expect(form.field('due')).toMatchObject({ required: false });
		expect(form.field('priority')).toMatchObject({
			type: ComponentType.StringSelect,
			required: false,
			min_values: 0,
			max_values: 1
		});
	});

	it('préremplit sans échapper le Markdown', () => {
		const filled = draft({
			title: '**Titre** `x`',
			description: '# note',
			assigneeDiscordIds: ['11', '12'],
			dueText: 'vendredi',
			priority: 'Urgente'
		});
		const form = read(createForm(KEY, filled, t));
		expect(form.field('title')?.value).toBe('**Titre** `x`');
		expect(form.field('description')?.value).toBe('# note');
		expect(form.field('due')?.value).toBe('vendredi');
		expect(form.field('assignees')?.default_values).toEqual([
			{ id: '11', type: 'user' },
			{ id: '12', type: 'user' }
		]);
		expect(form.field('priority')?.options).toEqual([
			{ label: '🟢 Basse', value: 'Basse', default: false },
			{ label: '🟡 Moyenne', value: 'Moyenne', default: false },
			{ label: '🔴 Haute', value: 'Haute', default: false },
			{ label: '🟣 Urgente', value: 'Urgente', default: true }
		]);
	});

	it('coupe des valeurs trop longues pour Discord', () => {
		const long = draft({
			title: 'a'.repeat(300),
			description: 'b'.repeat(3000),
			dueText: 'c'.repeat(300),
			assigneeDiscordIds: Array.from({ length: 12 }, (_, index) => String(index))
		});
		const form = read(createForm(KEY, long, t));
		expect(form.field('title')?.value).toHaveLength(200);
		expect(form.field('description')?.value).toHaveLength(2000);
		expect(form.field('due')?.value).toHaveLength(100);
		expect(form.field('assignees')?.default_values).toHaveLength(10);
	});
});

describe('formulaire de modification', () => {
	it('a les pôles au lieu de la description', () => {
		const form = read(editForm(KEY, draft({ poleIds: ['p2'] }), poles(3), t));
		expect(form.custom_id).toBe(`tasks:edit:${KEY}`);
		expect(form.ids).toEqual(['title', 'assignees', 'due', 'priority', 'pole']);
		expect(form.field('pole')).toMatchObject({ required: false, min_values: 0, max_values: 3 });
		expect(form.field('pole')?.options).toEqual([
			{ label: 'Pôle 2', value: 'p2', default: true },
			{ label: 'Pôle 0', value: 'p0', default: false },
			{ label: 'Pôle 1', value: 'p1', default: false }
		]);
	});

	it("montre 25 pôles au plus, ceux de la tâche d'abord, sans les pôles mis à part", () => {
		const filled = draft({ poleIds: ['p29'], keptPoleIds: ['p0'] });
		const options = read(editForm(KEY, filled, poles(30), t)).field('pole')?.options;
		const values = options?.map(({ value }) => value);
		expect(values).toEqual([
			'p29',
			...poles(30)
				.map(({ id }) => id)
				.slice(1, 25)
		]);
	});

	it("borne le nom d'un pôle, et nomme celui qui n'en a pas", () => {
		const odd = [
			{ id: 'a', name: 'x'.repeat(150) },
			{ id: 'b', name: '' }
		];
		const options = read(editForm(KEY, draft(), odd, t)).field('pole')?.options;
		expect(options).toMatchObject([{ label: 'x'.repeat(100) }, { label: 'b' }]);
	});

	it("n'a pas de champ pôle sans pôle à proposer", () => {
		const form = read(editForm(KEY, draft(), [], t));
		expect(form.ids).toEqual(['title', 'assignees', 'due', 'priority']);
	});

	it("dit ce qu'il garde sans le montrer", () => {
		const filled = draft({
			keptAssigneeIds: ['n-zoe'],
			keptPoleIds: ['disparu'],
			titleCut: true,
			original: draft()
		});
		const { labels } = read(editForm(KEY, filled, poles(2), t));
		expect(labels.get('title')?.description).toBe(fr.form.title.cut);
		expect(labels.get('assignees')?.description).toBe(fr.form.assignees.kept);
		expect(labels.get('pole')?.description).toBe(fr.form.pole.kept);
	});

	it('ne parle plus de titre coupé une fois le titre réécrit', () => {
		const filled = draft({ title: 'Nouveau', titleCut: true, original: draft({ title: 'a' }) });
		const { labels } = read(editForm(KEY, filled, poles(1), t));
		expect(labels.get('title')?.description).toBeUndefined();
	});

	it('tient dans les limites de Discord', () => {
		const filled = draft({
			keptAssigneeIds: ['n'],
			keptPoleIds: ['x'],
			titleCut: true,
			original: draft()
		});
		for (const modal of [createForm(KEY, filled, t), editForm(KEY, filled, poles(2), t)]) {
			const form = read(modal);
			expect(form.title.length).toBeLessThanOrEqual(45);
			for (const { label, description = '' } of form.components) {
				expect(label.length).toBeLessThanOrEqual(45);
				expect(description.length).toBeLessThanOrEqual(100);
			}
		}
	});
});

describe('lecture du formulaire', () => {
	it('lit la saisie et garde ce que le formulaire ne montre pas', () => {
		const previous = draft({ sourceUrl: 'https://discord.com/channels/1/2/3', poleIds: ['p1'] });
		const submitted = submitModal(createForm(KEY, previous, t), {
			title: '  Relancer  ',
			description: ' Avant mardi ',
			assignees: ['11', '12'],
			due: ' demain ',
			priority: ['Haute']
		});
		expect(readForm(submitted, previous)).toEqual({
			sourceUrl: 'https://discord.com/channels/1/2/3',
			poleIds: ['p1'],
			title: 'Relancer',
			description: 'Avant mardi',
			assigneeDiscordIds: ['11', '12'],
			dueText: 'demain',
			priority: 'Haute'
		});
	});

	it('vide ce qui a été effacé', () => {
		const previous = draft({
			title: 'x',
			description: 'y',
			assigneeDiscordIds: ['11'],
			dueText: 'demain',
			priority: 'Basse'
		});
		const submitted = submitModal(createForm(KEY, previous, t), {
			description: '',
			assignees: [],
			due: '',
			priority: []
		});
		expect(readForm(submitted, previous)).toEqual(draft({ title: 'x' }));
	});

	it('lit les pôles, et garde la description et ce qui est à part', () => {
		const previous = draft({
			taskId: 't1',
			title: 'x',
			description: 'gardée',
			poleIds: ['p0'],
			keptPoleIds: ['disparu'],
			keptAssigneeIds: ['n-zoe'],
			original: draft({ title: 'x', poleIds: ['p0'] })
		});
		const submitted = submitModal(editForm(KEY, previous, poles(3), t), { pole: ['p1', 'p2'] });
		expect(readForm(submitted, previous)).toEqual({ ...previous, poleIds: ['p1', 'p2'] });
	});

	it('met à part un pôle choisi qui a quitté la liste depuis', () => {
		const previous = draft({ title: 'x', poleIds: ['p0', 'parti', 'p1'], keptPoleIds: ['vieux'] });
		const submitted = submitModal(editForm(KEY, previous, poles(3), t), { pole: ['p1'] });
		expect(readForm(submitted, previous)).toMatchObject({
			poleIds: ['p1'],
			keptPoleIds: ['vieux', 'parti']
		});
	});

	it('refuse dans les tests une saisie qui ne vise aucun champ', () => {
		const modal = createForm(KEY, draft(), t);
		expect(() => submitModal(modal, { pole: [] })).toThrow('saisie sans champ : pole');
	});

	it("garde les pôles quand le champ n'est pas montré", () => {
		const previous = draft({ title: 'x', poleIds: ['p0'] });
		const submitted = submitModal(editForm(KEY, previous, [], t));
		expect(readForm(submitted, previous).poleIds).toEqual(['p0']);
	});
});
