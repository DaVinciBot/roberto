import type { Alerter } from '../../core/alerter.js';
import type { AuditEntry, AuditLog } from '../../core/audit.js';
import { describeError } from '../../core/errors.js';
import type { Logger } from '../../core/logger.js';
import { newReference } from '../../core/reference.js';
import type { RobertoClient } from './client.js';
import { assertInserted } from './errors.js';

export function createAuditLog(
	client: RobertoClient,
	{ alerter, logger }: { alerter: Alerter; logger: Logger }
): AuditLog {
	async function insert({ actorId, action, target, result, details }: AuditEntry): Promise<void> {
		const response = await client.from('audit_log').insert({
			actor_id: actorId,
			action,
			target: target ?? null,
			result,
			details: details ?? null
		});
		assertInserted(response);
	}

	async function report(action: string, error: unknown): Promise<void> {
		const reference = newReference();
		logger.error({ action, reference, error: describeError(error) }, 'audit non écrit');
		try {
			await alerter.alert({ source: 'audit', error, reference });
		} catch (failure) {
			logger.warn({ action, reference, error: describeError(failure) }, 'échec non signalé');
		}
	}

	return {
		async record(entry) {
			try {
				await insert(entry);
			} catch (error) {
				await report(entry.action, error);
			}
		}
	};
}
