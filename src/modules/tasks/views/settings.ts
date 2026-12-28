/* Les réglages des rappels, tels que `/rappels` les montre. */

import type { Translate, TranslationKey } from '../../../core/i18n.js';
import type { BureauSettings, MemberSettings } from '../domain/settings.js';

const WEEKDAY_KEYS = [
	'tasks:rappels.weekdays.monday',
	'tasks:rappels.weekdays.tuesday',
	'tasks:rappels.weekdays.wednesday',
	'tasks:rappels.weekdays.thursday',
	'tasks:rappels.weekdays.friday',
	'tasks:rappels.weekdays.saturday',
	'tasks:rappels.weekdays.sunday'
] as const satisfies readonly TranslationKey[];

const yesNo = (value: boolean, t: Translate): string =>
	t(value ? 'tasks:rappels.yes' : 'tasks:rappels.no');

function daysBefore(days: readonly number[], t: Translate): string {
	const named = days.map((count) => {
		if (count === 0) {
			return t('tasks:rappels.sameDay');
		}
		return count === 1 ? t('tasks:rappels.eve') : t('tasks:rappels.daysAhead', { count });
	});
	return named.join(', ') || t('tasks:rappels.never');
}

function weekdays(days: readonly number[], t: Translate): string {
	const named = WEEKDAY_KEYS.filter((_, index) => days.includes(index + 1)).map((key) => t(key));
	return named.join(', ') || t('tasks:rappels.never');
}

function lines(settings: BureauSettings, t: Translate): [keyof BureauSettings, string][] {
	const { enabled, hour, destination, assignmentNotice } = settings;
	return [
		['enabled', t('tasks:rappels.line.enabled', { value: yesNo(enabled, t) })],
		['hour', t('tasks:rappels.line.hour', { hour })],
		['daysBefore', t('tasks:rappels.line.before', { value: daysBefore(settings.daysBefore, t) })],
		[
			'overdueWeekdays',
			t('tasks:rappels.line.late', { value: weekdays(settings.overdueWeekdays, t) })
		],
		[
			'destination',
			t('tasks:rappels.line.destination', {
				value: t(`tasks:rappels.destination.${destination}`)
			})
		],
		['assignmentNotice', t('tasks:rappels.line.assignment', { value: yesNo(assignmentNotice, t) })]
	];
}

export function bureauView(bureau: BureauSettings, t: Translate): string {
	const shown = lines(bureau, t).map(([, line]) => line);
	const off = bureau.enabled ? [] : ['', t('tasks:rappels.bureauDisabled')];
	return [t('tasks:rappels.bureauTitle'), ...shown, ...off].join('\n');
}

/** Chaque ligne dit d'où elle vient ; des rappels coupés par le bureau le restent. */
export function memberView(
	shown: BureauSettings,
	{ bureau, own }: { bureau: BureauSettings; own: MemberSettings },
	t: Translate
): string {
	const rows = lines(shown, t).map(([field, line]) => {
		const chosen = own[field] !== undefined && (field !== 'enabled' || bureau.enabled);
		return `${line} ${t(chosen ? 'tasks:rappels.own' : 'tasks:rappels.fromBureau')}`;
	});
	const off = bureau.enabled ? [] : ['', t('tasks:rappels.disabledByBureau')];
	return [t('tasks:rappels.mineTitle'), ...rows, ...off].join('\n');
}
