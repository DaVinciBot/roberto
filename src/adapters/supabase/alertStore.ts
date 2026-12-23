import type { AlertStore } from '../alerts.js';
import type { RobertoClient } from './client.js';
import { toCoreError } from './errors.js';

export function createAlertStore(client: RobertoClient): AlertStore {
	return {
		async save({ source, errorName, reference }) {
			const { error, status } = await client
				.from('alerts')
				.insert({ source, error_name: errorName, reference });
			if (error) {
				throw toCoreError(error, status);
			}
		}
	};
}
