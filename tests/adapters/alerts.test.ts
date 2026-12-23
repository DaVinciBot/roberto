import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAlerter, type AlertStore } from '../../src/adapters/alerts.js';
import {
	answering,
	captureLogger,
	hanging,
	recordingFetch,
	useFakeTimeouts,
	type Answer
} from './support.js';

const WEBHOOK = 'https://discord.example.test/api/webhooks/1/jeton-secret';
const MINUTE = 60_000;

const input = (changes: { source?: string; error?: unknown; reference?: string } = {}) => ({
	source: 'purge',
	error: new TypeError('Relancer Alice'),
	reference: 'abcd1234',
	...changes
});

function setup(answer: Answer = answering(204), save?: AlertStore['save']) {
	const { fetch, requests } = recordingFetch(answer);
	const saved = vi.fn<AlertStore['save']>(save ?? (() => Promise.resolve()));
	const { logger, entries, output } = captureLogger();
	const clock = { time: Date.parse('2026-12-23T12:00:00Z') };
	const alerter = createAlerter(WEBHOOK, {
		store: { save: saved },
		logger,
		fetch,
		now: () => new Date(clock.time)
	});
	const content = (index = 0) => (requests[index]?.body as { content: string }).content;
	return { alerter, fetch, requests, saved, entries, output, clock, content };
}

const failing = (): Promise<never> => Promise.reject(new Error('Alice'));
const throwing = (): never => {
	throw new Error('Alice');
};

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe('createAlerter : envoi', () => {
	it('envoie source, type, code et référence aux deux destinations', async () => {
		const { alerter, requests, saved, content } = setup();
		const error = Object.assign(new TypeError('Relancer Alice'), { code: 50013 });

		await alerter.alert(input({ error }));

		expect(requests[0]).toMatchObject({ method: 'POST', redirect: 'error' });
		expect(requests[0]?.url.href).toBe(WEBHOOK);
		expect(requests[0]?.headers.get('content-type')).toBe('application/json');
		expect(content()).toBe(
			'**Alerte Roberto**\nSource : `purge`\nErreur : `TypeError`\nCode : `50013`\nRéférence : `abcd1234`'
		);
		expect(saved).toHaveBeenCalledWith({
			source: 'purge',
			errorName: 'TypeError',
			reference: 'abcd1234'
		});
	});

	it("n'envoie que source, type d'erreur et référence", async () => {
		const { alerter, requests, saved, content } = setup();

		await alerter.alert(input());

		expect(JSON.stringify([requests[0]?.body, saved.mock.calls])).not.toContain('Alice');
		expect(content()).not.toContain('Code');
		expect(Object.keys(requests[0]?.body as object)).toEqual(['content', 'allowed_mentions']);
	});

	it('ne laisse aucune mention active', async () => {
		const { alerter, requests } = setup();

		await alerter.alert(input());

		expect(requests[0]?.body).toHaveProperty('allowed_mentions', { parse: [] });
	});

	it('neutralise le Markdown et les mentions, sans saut de ligne', async () => {
		const { alerter, content } = setup();

		await alerter.alert(input({ source: '`@everyone`\n**<@123>**' }));

		expect(content().split('\n')[1]).toBe("Source : `'@everyone' **<@123>**`");
	});

	it('tronque les valeurs pour rester sous la limite de Discord', async () => {
		const { alerter, content } = setup();
		const long = 'x'.repeat(5000);
		const error = Object.assign(new Error(), { name: long, code: long });

		await alerter.alert({ source: long, error, reference: long });

		expect(content().length).toBeLessThanOrEqual(2000);
		expect(content()).toContain('Référence');
	});
});

describe('createAlerter : pannes', () => {
	it.each([
		['rejette', failing],
		['lève', throwing]
	])("envoie l'alerte sur Discord même si Supabase %s", async (_, save) => {
		const { alerter, fetch, entries, output } = setup(answering(204), save);

		await expect(alerter.alert(input())).resolves.toBeUndefined();

		expect(fetch).toHaveBeenCalledOnce();
		expect(entries()).toContainEqual(
			expect.objectContaining({ level: 'warn', destination: 'supabase', reference: 'abcd1234' })
		);
		expect(output()).not.toContain('Alice');
	});

	it.each([
		['rejette', failing],
		['lève', throwing],
		['répond 500', answering(500, { message: 'Alice' })],
		['répond 404', answering(404, { message: 'Alice' })]
	])('écrit dans Supabase même si le webhook %s', async (_, answer) => {
		const { alerter, saved, entries, output } = setup(answer);

		await expect(alerter.alert(input())).resolves.toBeUndefined();

		expect(saved).toHaveBeenCalledOnce();
		expect(entries()).toContainEqual(
			expect.objectContaining({ level: 'warn', destination: 'discord' })
		);
		expect(output()).not.toMatch(/Alice|jeton-secret/);
	});

	it('ne lève jamais, même si les deux échouent, et ne boucle pas', async () => {
		const { alerter, fetch, saved } = setup(throwing, throwing);

		await expect(alerter.alert(input())).resolves.toBeUndefined();

		expect(fetch).toHaveBeenCalledOnce();
		expect(saved).toHaveBeenCalledOnce();
	});

	it('supporte un fetch qui lève de façon synchrone', async () => {
		const { logger } = captureLogger();
		const save = vi.fn(() => Promise.resolve());
		const alerter = createAlerter(WEBHOOK, {
			store: { save },
			logger,
			fetch: throwing,
			now: () => new Date()
		});

		await expect(alerter.alert(input())).resolves.toBeUndefined();

		expect(save).toHaveBeenCalledOnce();
	});

	it.each([
		['réussie', 204, () => Promise.resolve()],
		['refusée, même si la libération échoue', 500, () => Promise.reject(new Error('Alice'))]
	])('abandonne le corps non lu de la réponse %s', async (_, status, release) => {
		const cancel = vi.fn(release);
		const response = { ok: status < 300, status, body: { cancel } } as unknown as Response;
		const { alerter, entries, output } = setup(() => response);

		await alerter.alert(input());

		expect(cancel).toHaveBeenCalledOnce();
		expect(entries().filter((entry) => entry.level === 'warn')).toHaveLength(status < 300 ? 0 : 1);
		expect(output()).not.toContain('Alice');
	});

	it("n'attend pas Discord pour écrire dans Supabase, ni l'inverse", () => {
		const never = () => new Promise<never>(() => undefined);
		const { alerter, fetch, saved } = setup(never, never);

		void alerter.alert(input());

		expect(fetch).toHaveBeenCalledOnce();
		expect(saved).toHaveBeenCalledOnce();
	});

	it.each([
		['le webhook', hanging, undefined],
		['un webhook sourd au signal', () => new Promise<never>(() => undefined), undefined],
		['Supabase', answering(204), () => new Promise<never>(() => undefined)]
	])('rend la main après 5 secondes si %s ne répond pas', async (_, answer, save) => {
		useFakeTimeouts();
		const { alerter } = setup(answer, save);
		const done = vi.fn();

		void alerter.alert(input()).then(done);
		await vi.advanceTimersByTimeAsync(4999);
		expect(done).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);

		expect(done).toHaveBeenCalledOnce();
	});

	it('interrompt la requête du webhook après 5 secondes', async () => {
		useFakeTimeouts();
		const { alerter, requests } = setup(hanging);

		void alerter.alert(input());
		await vi.advanceTimersByTimeAsync(5000);

		expect(requests[0]?.signal?.aborted).toBe(true);
	});

	it('ne laisse aucun minuteur après un envoi', async () => {
		vi.useFakeTimers();
		vi.spyOn(AbortSignal, 'timeout').mockReturnValue(new AbortController().signal);
		const { alerter } = setup();

		await alerter.alert(input());

		expect(vi.getTimerCount()).toBe(0);
	});
});

describe("createAlerter : une alerte par quart d'heure", () => {
	it("n'envoie qu'une alerte par source et par erreur toutes les 15 minutes", async () => {
		const { alerter, fetch, saved, clock } = setup();

		await alerter.alert(input());
		clock.time += 15 * MINUTE - 1;
		await alerter.alert(input());
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(saved).toHaveBeenCalledTimes(1);

		clock.time += 1;
		await alerter.alert(input());
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(saved).toHaveBeenCalledTimes(2);
	});

	it('journalise la référence des alertes non répétées', async () => {
		const { alerter, entries, output } = setup();

		await alerter.alert(input());
		await alerter.alert(input({ reference: 'ffff0000' }));

		expect(entries()).toContainEqual(
			expect.objectContaining({ level: 'info', source: 'purge', reference: 'ffff0000' })
		);
		expect(output()).not.toContain('Alice');
	});

	it.each([
		['de source', { source: 'audit' }],
		["de type d'erreur", { error: new RangeError() }],
		['de code', { error: Object.assign(new TypeError(), { code: 'ENOENT' }) }]
	])('alerte à nouveau si change %s', async (_, changes) => {
		const { alerter, fetch } = setup();

		await alerter.alert(input());
		await alerter.alert(input(changes));

		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it("n'en envoie qu'une pour des erreurs simultanées", async () => {
		const { alerter, fetch, saved } = setup();

		await Promise.all([alerter.alert(input()), alerter.alert(input())]);

		expect(fetch).toHaveBeenCalledOnce();
		expect(saved).toHaveBeenCalledOnce();
	});

	it("Discord en panne : une ligne par quart d'heure, et Discord réessayé", async () => {
		let status = 500;
		const { alerter, fetch, saved, entries, clock } = setup(() => new Response(null, { status }));

		await alerter.alert(input());
		await alerter.alert(input({ reference: 'ffff0000' }));
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(saved).toHaveBeenCalledOnce();
		expect(entries()).toContainEqual(
			expect.objectContaining({ level: 'info', destination: 'supabase', reference: 'ffff0000' })
		);

		status = 204;
		await alerter.alert(input());
		await alerter.alert(input());
		expect(fetch).toHaveBeenCalledTimes(3);
		expect(saved).toHaveBeenCalledOnce();

		clock.time += 15 * MINUTE;
		await alerter.alert(input());
		expect(saved).toHaveBeenCalledTimes(2);
	});

	it('garde la fenêtre quand Discord limite le débit', async () => {
		const { alerter, fetch, entries, clock } = setup(answering(429));

		await alerter.alert(input());
		clock.time += 15 * MINUTE - 1;
		await alerter.alert(input());
		expect(fetch).toHaveBeenCalledOnce();
		expect(entries()).toContainEqual(
			expect.objectContaining({ level: 'warn', destination: 'discord' })
		);

		clock.time += 1;
		await alerter.alert(input());
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it("Supabase en panne : un message par quart d'heure, et la table réessayée", async () => {
		let down = true;
		const save = () => (down ? failing() : Promise.resolve());
		const { alerter, fetch, saved, entries, clock } = setup(answering(204), save);

		await alerter.alert(input());
		await alerter.alert(input({ reference: 'ffff0000' }));
		expect(saved).toHaveBeenCalledTimes(2);
		expect(fetch).toHaveBeenCalledOnce();
		expect(entries()).toContainEqual(
			expect.objectContaining({ level: 'info', destination: 'discord', reference: 'ffff0000' })
		);

		down = false;
		await alerter.alert(input());
		await alerter.alert(input());
		expect(saved).toHaveBeenCalledTimes(3);
		expect(fetch).toHaveBeenCalledOnce();

		clock.time += 15 * MINUTE;
		await alerter.alert(input());
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it('oublie les fenêtres expirées', async () => {
		const { alerter, fetch, clock } = setup();
		const start = clock.time;

		await alerter.alert(input());
		clock.time = start + 15 * MINUTE;
		await alerter.alert(input({ source: 'audit' }));
		// L'horloge recule : seule une fenêtre oubliée laisse repartir l'alerte.
		clock.time = start + MINUTE;
		await alerter.alert(input());

		expect(fetch).toHaveBeenCalledTimes(3);
	});
});
