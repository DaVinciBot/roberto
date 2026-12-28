import { describe, expect, it } from 'vitest';
import type { Task } from '../../../src/modules/tasks/domain/task.js';
import {
	checkDraft,
	createDrafts,
	editDraft,
	type Draft
} from '../../../src/modules/tasks/drafts.js';

const MINUTE = 60_000;

function clock() {
	let time = Date.parse('2026-12-28T10:00:00Z');
	return {
		now: () => new Date(time),
		pass: (ms: number) => {
			time += ms;
		}
	};
}

const draft = (changes: Partial<Draft> = {}): Draft => ({
	title: 'Relancer',
	assigneeDiscordIds: [],
	dueText: '',
	poleIds: [],
	...changes
});

const LINKS = new Map([['d-ada', 'n-ada']]);
const accounts = {
	notionIdOf: (discordId: string) => LINKS.get(discordId),
	discordIdOf: (notionId: string) => [...LINKS].find(([, other]) => other === notionId)?.[0]
};
const TODAY = '2026-12-28';

describe('brouillons', () => {
	it('rend le brouillon à son auteur, une seule fois', () => {
		const drafts = createDrafts({ now: clock().now });
		const key = drafts.save('owner', draft());
		expect(drafts.take('owner', key)).toEqual(draft());
		expect(drafts.take('owner', key)).toBeUndefined();
	});

	it('ne rend ni ne consomme le brouillon pour un autre', () => {
		const drafts = createDrafts({ now: clock().now });
		const key = drafts.save('owner', draft());
		expect(drafts.take('intrus', key)).toBeUndefined();
		expect(drafts.take('owner', key)).toEqual(draft());
	});

	it('expire après 15 minutes', () => {
		const time = clock();
		const drafts = createDrafts({ now: time.now });
		const kept = drafts.save('owner', draft());
		const lost = drafts.save('owner', draft());
		time.pass(15 * MINUTE - 1);
		expect(drafts.take('owner', kept)).toBeDefined();
		time.pass(1);
		expect(drafts.take('owner', lost)).toBeUndefined();
	});

	it('tire des clés distinctes, courtes et imprévisibles', () => {
		const drafts = createDrafts({ now: clock().now });
		const keys = Array.from({ length: 50 }, (_, index) =>
			drafts.save(`o${String(index)}`, draft())
		);
		expect(new Set(keys).size).toBe(50);
		for (const key of keys) {
			expect(key).toMatch(/^[\w-]{16}$/);
		}
	});

	it('garde cinq brouillons par personne : le plus ancien part', () => {
		const drafts = createDrafts({ now: clock().now });
		const other = drafts.save('autre', draft());
		const keys = Array.from({ length: 6 }, () => drafts.save('owner', draft()));
		expect(keys.map((key) => drafts.take('owner', key) !== undefined)).toEqual([
			false,
			true,
			true,
			true,
			true,
			true
		]);
		expect(drafts.take('autre', other)).toBeDefined();
	});
});

describe('vérification', () => {
	it('rend la tâche à créer', () => {
		const checked = checkDraft(
			draft({
				title: '  Relancer  ',
				description: 'Avant mardi',
				sourceUrl: 'https://discord.com/channels/1/2/3',
				assigneeDiscordIds: ['d-ada'],
				dueText: 'demain',
				priority: 'Haute',
				poleIds: ['p1']
			}),
			accounts,
			TODAY
		);
		expect(checked).toEqual({
			ok: true,
			task: {
				title: 'Relancer',
				description: 'Avant mardi',
				sourceUrl: 'https://discord.com/channels/1/2/3',
				assigneeIds: ['n-ada'],
				due: '2026-12-29',
				priority: 'Haute',
				poleIds: ['p1']
			}
		});
	});

	it("n'exige que le titre", () => {
		expect(checkDraft(draft({ description: '  ' }), accounts, TODAY)).toEqual({
			ok: true,
			task: { title: 'Relancer', assigneeIds: [], poleIds: [] }
		});
	});

	it("refuse un titre fait d'espaces", () => {
		const checked = checkDraft(draft({ title: ' \u00a0 ', dueText: 'jamais' }), accounts, TODAY);
		expect(checked).toEqual({ ok: false, reason: 'emptyTitle', unlinked: [] });
	});

	it.each(['jamais', '31/02', '2026-12-27'])('refuse la date « %s »', (dueText) => {
		expect(checkDraft(draft({ dueText }), accounts, TODAY)).toEqual({
			ok: false,
			reason: 'badDate',
			unlinked: []
		});
	});

	it('nomme tous les assignés sans compte associé', () => {
		const assigneeDiscordIds = ['d-ada', 'd-bob', 'd-cam'];
		expect(checkDraft(draft({ assigneeDiscordIds }), accounts, TODAY)).toEqual({
			ok: false,
			reason: 'unlinked',
			unlinked: ['d-bob', 'd-cam']
		});
		expect(checkDraft(draft({ assigneeDiscordIds, dueText: 'x' }), accounts, TODAY)).toEqual({
			ok: false,
			reason: 'badDate',
			unlinked: ['d-bob', 'd-cam']
		});
	});

	it('accepte une date passée laissée telle quelle, pas une nouvelle', () => {
		const original = { ...draft(), dueText: '10/01/2026' };
		const unchanged = checkDraft(draft({ dueText: '10/01/2026', original }), accounts, TODAY);
		expect(unchanged).toMatchObject({ ok: true, task: { due: '2026-01-10' } });
		const changed = checkDraft(draft({ dueText: '11/01/2026', original }), accounts, TODAY);
		expect(changed).toMatchObject({ ok: false, reason: 'badDate' });
	});

	it('garde les assignés et les pôles que le formulaire ne montre pas, sans doublon', () => {
		const checked = checkDraft(
			draft({
				assigneeDiscordIds: ['d-ada'],
				keptAssigneeIds: ['n-zoe', 'n-ada'],
				poleIds: ['p1'],
				keptPoleIds: ['p2']
			}),
			accounts,
			TODAY
		);
		expect(checked).toMatchObject({
			ok: true,
			task: { assigneeIds: ['n-ada', 'n-zoe'], poleIds: ['p1', 'p2'] }
		});
	});
});

const task = (changes: Partial<Task> = {}): Task => ({
	id: 't1',
	url: 'https://notion.so/t1',
	title: 'Relancer',
	status: 'En cours',
	assigneeIds: [],
	poleIds: [],
	subtaskIds: [],
	blockedByIds: [],
	...changes
});

const poles = (count: number) =>
	Array.from({ length: count }, (_, index) => ({
		id: `p${String(index)}`,
		name: `Pôle ${String(index)}`
	}));

describe("brouillon d'une tâche à modifier", () => {
	it('préremplit, et retient les valeurs montrées', () => {
		const due = { start: '2026-01-10T23:30:00.000Z', end: '2027-03-01' };
		const edited = editDraft(
			task({ assigneeIds: ['n-ada'], due, priority: 'Basse', poleIds: ['p1'] }),
			poles(3),
			accounts
		);
		const shown = {
			title: 'Relancer',
			assigneeDiscordIds: ['d-ada'],
			dueText: '11/01/2026',
			priority: 'Basse',
			poleIds: ['p1']
		};
		expect(edited).toEqual({
			...shown,
			taskId: 't1',
			keptAssigneeIds: [],
			keptPoleIds: [],
			original: shown
		});
	});

	it('met à part les assignés sans compte et ceux au-delà de dix', () => {
		const ids = Array.from({ length: 11 }, (_, index) => `n${String(index)}`);
		const many = { discordIdOf: (notionId: string) => notionId.replace('n', 'd') };
		expect(editDraft(task({ assigneeIds: ids }), [], many).keptAssigneeIds).toEqual(['n10']);
		const edited = editDraft(task({ assigneeIds: ['n-zoe', 'n-ada'] }), [], accounts);
		expect(edited.assigneeDiscordIds).toEqual(['d-ada']);
		expect(edited.keptAssigneeIds).toEqual(['n-zoe']);
	});

	it('met à part les pôles inconnus et ceux au-delà de 25', () => {
		const all = poles(27);
		const poleIds = [...all.map(({ id }) => id).slice(1), 'disparu'];
		const edited = editDraft(task({ poleIds }), all, accounts);
		expect(edited.poleIds).toEqual(poleIds.slice(0, 25));
		expect(edited.keptPoleIds).toEqual(['p26', 'disparu']);
	});

	it('met le titre sur une ligne, et le coupe à 200 caractères en le disant', () => {
		expect(editDraft(task({ title: ' a\nb ' }), [], accounts).title).toBe('a b');
		const long = editDraft(task({ title: `${'a'.repeat(199)}😀fin` }), [], accounts);
		expect(long.title).toBe('a'.repeat(199));
		expect(long.titleCut).toBe(true);
		expect(long.original?.title).toBe(long.title);
	});
});
