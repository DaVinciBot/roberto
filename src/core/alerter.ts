/** Prévient les mainteneurs d'une erreur. Partagé avec les adaptateurs qui l'implémentent. */
export interface Alerter {
	alert(input: { source: string; error: unknown; reference: string }): Promise<void>;
}
