import { describe, expect, it } from 'vitest';
import { TransientError } from '../../../src/core/errors.js';
import { ADA, createRemindersHarness } from '../../support/remindersHarness.js';

type Harness = Awaited<ReturnType<typeof createRemindersHarness>>;

async function run(h: Harness, subcommand: string, given: Record<string, unknown> = {}) {
	const fake = await h.command('rappels', given, { subcommand });
	const [sent] = fake.sent;
	expect(sent?.private).toBe(true);
	return sent?.content ?? '';
}

const off = () => createRemindersHarness({ bureau: null });

describe('/rappels bureau', () => {
	it('montre les réglages sans rien écrire', async () => {
		const h = await off();

		const reply = await run(h, 'bureau');

		expect(reply).toBe(
			[
				'**Rappels du bureau**',
				'Activés : non',
				'Heure : 9 h, à Paris',
				"Avant l'échéance : la veille, le jour même",
				'En retard : le lundi',
				'Destination : message privé',
				"Prévenir d'une assignation : oui",
				'',
				"Rien ne part tant qu'ils sont désactivés."
			].join('\n')
		);
		expect(h.entries).toEqual([]);
	});

	it('change les réglages donnés et audite leurs noms seulement', async () => {
		const h = await off();

		const reply = await run(h, 'bureau', {
			actif: true,
			heure: 18,
			avant: '7,0',
			retard: 'jamais',
			destination: 'both',
			assignation: false
		});

		expect(reply).toContain("C'est noté.");
		expect(reply).toContain("Avant l'échéance : 7 jours avant, le jour même");
		expect(reply).toContain('En retard : jamais');
		await expect(h.repository.settings.bureau()).resolves.toEqual({
			enabled: true,
			hour: 18,
			daysBefore: [7, 0],
			overdueWeekdays: [],
			destination: 'both',
			assignmentNotice: false
		});
		expect(h.entries).toEqual([
			{
				actorId: ADA.discordId,
				action: 'reminders.settings',
				target: 'bureau',
				result: 'success',
				details: {
					fields: [
						'enabled',
						'hour',
						'daysBefore',
						'overdueWeekdays',
						'destination',
						'assignmentNotice'
					]
				}
			}
		]);
	});

	it.each([
		[{ avant: 'bientôt' }, '`1,0`'],
		[{ retard: 'lundis' }, '`lundi,jeudi`'],
		[{ heure: 24 }, 'de 0 à 23']
	])('refuse %o avec un exemple, sans rien changer', async (given, example) => {
		const h = await off();

		const reply = await run(h, 'bureau', { actif: true, ...given });

		expect(reply).toContain(example);
		expect(reply).toContain("Rien n'est changé.");
		await expect(h.repository.settings.bureau()).resolves.toMatchObject({ enabled: false });
		expect(h.entries).toEqual([]);
	});

	it('audite un échec de la base', async () => {
		const h = await off();
		h.repository.settings.saveBureau = () => Promise.reject(new TransientError('base'));

		await run(h, 'bureau', { actif: true });

		expect(h.entries).toMatchObject([{ action: 'reminders.settings', result: 'failure' }]);
	});
});

describe('/rappels moi', () => {
	it('demande un compte associé', async () => {
		const h = await off();
		await h.repository.accounts.unlink(ADA.discordId);
		await h.restart();

		const reply = await run(h, 'moi', { heure: 8 });

		expect(reply).toContain('`/compte associer`');
		await expect(h.repository.settings.member(ADA.discordId)).resolves.toBeUndefined();
	});

	it("dit d'où vient chaque réglage", async () => {
		const h = await createRemindersHarness();

		const reply = await run(h, 'moi', { heure: 8 });

		expect(reply).toContain('**Tes rappels**');
		expect(reply).toContain('Heure : 8 h, à Paris (ton réglage)');
		expect(reply).toContain('En retard : le lundi (réglage du bureau)');
		expect(reply).toContain('Activés : oui (réglage du bureau)');
		expect(h.entries).toMatchObject([{ target: ADA.discordId, details: { fields: ['hour'] } }]);
	});

	it('cumule les réglages et les remet à ceux du bureau', async () => {
		const h = await createRemindersHarness();
		await run(h, 'moi', { heure: 8 });
		await run(h, 'moi', { actif: false });

		await expect(h.repository.settings.member(ADA.discordId)).resolves.toEqual({
			hour: 8,
			enabled: false
		});

		const reply = await run(h, 'moi', { reinitialiser: true });

		expect(reply).toContain('Heure : 9 h, à Paris (réglage du bureau)');
		await expect(h.repository.settings.member(ADA.discordId)).resolves.toBeUndefined();
	});

	it('dit quand le bureau a coupé les rappels', async () => {
		const h = await off();

		const reply = await run(h, 'moi', { actif: true });

		expect(reply).toContain('Activés : non (réglage du bureau)');
		expect(reply).toContain('désactivés pour tout le bureau');
	});

	it("perd ses réglages avec l'association", async () => {
		const h = await createRemindersHarness();
		await run(h, 'moi', { heure: 8 });

		await h.repository.accounts.unlink(ADA.discordId);

		await expect(h.repository.settings.member(ADA.discordId)).resolves.toBeUndefined();
	});
});
