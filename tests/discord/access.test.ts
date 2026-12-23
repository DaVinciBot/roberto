import type { Interaction } from 'discord.js';
import { describe, expect, it } from 'vitest';
import type { AccessRule } from '../../src/core/permissions.js';
import { isAllowed, memberRoleIds } from '../../src/discord/access.js';

const roles = { bureau: '2000' };
const rule: AccessRule = { anyOf: ['bureau'] };
const member = (value: unknown) => value as Interaction['member'];

describe('isAllowed', () => {
	it('accepte un membre qui a l’un des rôles de la règle', () => {
		expect(isAllowed(['1', '2000'], rule, roles)).toBe(true);
	});

	it('refuse un membre sans le rôle', () => {
		expect(isAllowed(['1', '2'], rule, roles)).toBe(false);
		expect(isAllowed([], rule, roles)).toBe(false);
	});

	it('refuse tout le monde quand la règle ne nomme aucun rôle', () => {
		expect(isAllowed(['2000'], { anyOf: [] }, roles)).toBe(false);
	});
});

describe('memberRoleIds', () => {
	it('lit les rôles d’un membre du cache', () => {
		const cached = { roles: { cache: new Map([['2000', {}]]) } };

		expect(memberRoleIds(member(cached))).toEqual(['2000']);
	});

	it('lit les rôles d’un membre brut de l’API', () => {
		expect(memberRoleIds(member({ roles: ['2000'] }))).toEqual(['2000']);
	});

	it.each([
		['absent', null],
		['non défini', undefined],
		['sans rôles', {}],
		['aux rôles illisibles', { roles: '2000' }],
		['aux rôles nuls', { roles: null }]
	])('ne donne aucun rôle à un membre %s', (_case, value) => {
		expect(memberRoleIds(member(value))).toEqual([]);
	});
});
