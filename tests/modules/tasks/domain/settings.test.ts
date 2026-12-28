import { describe, expect, it } from 'vitest';
import {
	DEFAULT_SETTINGS,
	effectiveSettings,
	type BureauSettings
} from '../../../../src/modules/tasks/domain/settings.js';

const bureau: BureauSettings = { ...DEFAULT_SETTINGS, enabled: true, hour: 8 };

describe('DEFAULT_SETTINGS', () => {
	it('laisse les rappels coupés, à 9 h, la veille et le jour même, le lundi en retard', () => {
		expect(DEFAULT_SETTINGS).toStrictEqual({
			enabled: false,
			hour: 9,
			daysBefore: [1, 0],
			overdueWeekdays: [1],
			destination: 'dm',
			assignmentNotice: true
		});
	});
});

describe('effectiveSettings', () => {
	it('reprend les réglages du bureau sans réglage personnel', () => {
		expect(effectiveSettings(bureau, undefined)).toStrictEqual(bureau);
		expect(effectiveSettings(bureau, {})).toStrictEqual(bureau);
	});

	it('ne remplace que le réglage personnel donné', () => {
		expect(effectiveSettings(bureau, { hour: 18 })).toStrictEqual({ ...bureau, hour: 18 });
	});

	it('remplace aussi par une liste vide ou faux', () => {
		expect(effectiveSettings(bureau, { daysBefore: [], assignmentNotice: false })).toStrictEqual({
			...bureau,
			daysBefore: [],
			assignmentNotice: false
		});
	});

	it.each([
		[true, undefined, true],
		[true, true, true],
		[true, false, false],
		[false, undefined, false],
		[false, true, false],
		[false, false, false]
	])('bureau %s et membre %s : activé %s', (office, own, enabled) => {
		const member = own === undefined ? {} : { enabled: own };

		expect(effectiveSettings({ ...bureau, enabled: office }, member).enabled).toBe(enabled);
	});
});
