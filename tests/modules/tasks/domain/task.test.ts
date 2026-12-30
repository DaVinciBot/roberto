import { describe, expect, it } from 'vitest';
import { isOpen, STATUSES } from '../../../../src/modules/tasks/domain/task.js';

describe('isOpen', () => {
	it('ferme seulement les statuts finis', () => {
		expect(STATUSES.filter((status) => !isOpen(status))).toEqual([
			'Terminée',
			'Annulée',
			'Archivée'
		]);
	});
});
