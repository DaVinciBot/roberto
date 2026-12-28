/** Où partent les rappels : en message privé, dans le salon du pôle, ou les deux. */
export const DESTINATIONS = ['dm', 'channel', 'both'] as const;

export type Destination = (typeof DESTINATIONS)[number];

export interface BureauSettings {
	readonly enabled: boolean;
	/** Heure de Paris, de 0 à 23. */
	readonly hour: number;
	/** Nombre de jours avant l'échéance. */
	readonly daysBefore: readonly number[];
	/** De 1 (lundi) à 7 (dimanche). */
	readonly overdueWeekdays: readonly number[];
	readonly destination: Destination;
	readonly assignmentNotice: boolean;
}

/** Les réglages qu'une personne a choisis ; un réglage absent suit le bureau. */
export type MemberSettings = Partial<BureauSettings>;

export const DEFAULT_SETTINGS: BureauSettings = {
	enabled: false,
	hour: 9,
	daysBefore: [1, 0],
	overdueWeekdays: [1],
	destination: 'dm',
	assignmentNotice: true
};

/** Les rappels ne sont actifs que si le bureau et la personne les laissent actifs. */
export function effectiveSettings(
	bureau: BureauSettings,
	member: MemberSettings | undefined
): BureauSettings {
	return { ...bureau, ...member, enabled: bureau.enabled && (member?.enabled ?? true) };
}
