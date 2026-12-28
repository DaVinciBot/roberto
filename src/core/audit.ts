/* Journal d'audit : ce que les modules demandent. L'adaptateur l'écrit. */

export interface AuditEntry {
	actorId: string;
	action: string;
	target?: string;
	result: 'success' | 'failure';
	/** Noms de champs et identifiants seulement : jamais de valeur, de titre ni de nom. */
	details?: Record<string, string | string[]>;
}

export interface AuditLog {
	/**
	 * Ne rejette jamais : un échec d'écriture alerte mais ne bloque pas l'action.
	 * Peut prendre environ 10 s en panne totale : l'appelant doit avoir répondu à
	 * l'interaction, ou l'avoir différée, avant.
	 */
	record(entry: AuditEntry): Promise<void>;
}
