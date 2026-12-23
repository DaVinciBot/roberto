import type { AlertStore } from '../alerts.js';
import type { RobertoClient } from './client.js';
import { assertInserted } from './errors.js';

export function createAlertStore(client: RobertoClient): AlertStore {
	return {
		async save({ source, errorName, reference }) {
			assertInserted(
				await client.from('alerts').insert({ source, error_name: errorName, reference })
			);
		}
	};
}
