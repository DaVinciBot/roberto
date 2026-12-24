import { afterAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/core/config.js';
import { ConfigError } from '../../src/core/errors.js';
import { createSecretFiles } from './secretFiles.js';

const files = createSecretFiles();
afterAll(files.cleanup);

const valid: NodeJS.ProcessEnv = {
	DISCORD_APPLICATION_ID: '000000000000000001',
	DISCORD_GUILD_ID: '000000000000000002',
	DISCORD_BUREAU_ROLE_ID: '000000000000000003',
	SUPABASE_URL: 'https://projet.supabase.example',
	DISCORD_TOKEN_FILE: files.fileWith('jeton-factice\n'),
	SUPABASE_SERVICE_ROLE_KEY_FILE: files.fileWith('cle-factice\n'),
	ALERT_WEBHOOK_URL_FILE: files.fileWith('https://alertes.example/webhook\n')
};

function messageOf(run: () => unknown): string {
	try {
		run();
	} catch (error) {
		if (error instanceof ConfigError) {
			return error.message;
		}
		throw error;
	}
	throw new Error('la configuration aurait dû être refusée');
}

const failure = (env: NodeJS.ProcessEnv): string =>
	messageOf(() => loadConfig({ ...valid, ...env }));

describe('loadConfig', () => {
	it('construit la configuration avec les valeurs par défaut', () => {
		expect(loadConfig(valid)).toEqual({
			nodeEnv: 'development',
			port: 3000,
			logLevel: 'info',
			discord: {
				token: 'jeton-factice',
				applicationId: '000000000000000001',
				guildId: '000000000000000002',
				bureauRoleId: '000000000000000003'
			},
			supabase: { url: 'https://projet.supabase.example', serviceRoleKey: 'cle-factice' },
			alertWebhookUrl: 'https://alertes.example/webhook'
		});
	});

	it('lit les valeurs fournies', () => {
		const config = loadConfig({
			...valid,
			NODE_ENV: 'production',
			PORT: '8080',
			LOG_LEVEL: 'debug'
		});

		expect(config).toMatchObject({ nodeEnv: 'production', port: 8080, logLevel: 'debug' });
	});

	it('traite une variable vide comme absente', () => {
		const config = loadConfig({ ...valid, PORT: '', LOG_LEVEL: '  ', DISCORD_TOKEN: '' });

		expect(config).toMatchObject({ port: 3000, logLevel: 'info' });
	});

	it("liste toutes les variables fautives d'un coup", () => {
		expect(() => loadConfig({})).toThrow(ConfigError);
		const message = messageOf(() => loadConfig({}));

		expect(message).toMatch(/DISCORD_GUILD_ID[^]*SUPABASE_URL/);
		for (const name of [
			'DISCORD_APPLICATION_ID',
			'DISCORD_BUREAU_ROLE_ID',
			'DISCORD_TOKEN_FILE',
			'SUPABASE_SERVICE_ROLE_KEY_FILE',
			'ALERT_WEBHOOK_URL_FILE'
		]) {
			expect(message).toContain(name);
		}
	});

	it.each(['DISCORD_APPLICATION_ID', 'DISCORD_GUILD_ID', 'DISCORD_BUREAU_ROLE_ID'])(
		'exige un identifiant Discord de 17 à 20 chiffres pour %s',
		(name) => {
			for (const value of ['1'.repeat(16), '1'.repeat(21), 'abcdefghijklmnopqr']) {
				expect(failure({ [name]: value })).toContain(name);
			}
			for (const value of ['1'.repeat(17), '1'.repeat(20)]) {
				expect(() => loadConfig({ ...valid, [name]: value })).not.toThrow();
			}
		}
	);

	it("dit qu'une URL Supabase absente est requise, et non mal formée", () => {
		expect(failure({ SUPABASE_URL: '' })).toContain('SUPABASE_URL : variable requise');
		expect(failure({ SUPABASE_URL: 'x' })).toContain('SUPABASE_URL : doit être une URL https');
	});

	it.each([
		'http://localhost:54321',
		'http://127.0.0.1:54321',
		'http://[::1]:54321',
		'https://projet.supabase.example'
	])('accepte %s, pour Supabase comme pour les alertes', (url) => {
		const env = { SUPABASE_URL: url, ALERT_WEBHOOK_URL_FILE: files.fileWith(url) };

		expect(() => loadConfig({ ...valid, ...env })).not.toThrow();
	});

	it.each(['http://projet.supabase.example', 'http://localhost.example', 'http://192.168.0.1'])(
		'refuse %s, en clair hors de la machine',
		(url) => {
			const message = failure({
				SUPABASE_URL: url,
				ALERT_WEBHOOK_URL_FILE: files.fileWith(url)
			});

			expect(message).toContain('SUPABASE_URL : doit être une URL https');
			expect(message).toContain('ALERT_WEBHOOK_URL_FILE : le contenu doit être une URL https');
			expect(message).not.toContain(url);
		}
	);

	it.each([
		['PORT', '0'],
		['PORT', '65536'],
		['PORT', '80.5'],
		['PORT', 'abc'],
		['LOG_LEVEL', 'verbose'],
		['NODE_ENV', 'staging'],
		['SUPABASE_URL', 'pas-une-url'],
		['SUPABASE_URL', 'ftp://projet.supabase.example']
	])('refuse %s=%s', (name, value) => {
		expect(failure({ [name]: value })).toContain(name);
	});

	it.each(['DISCORD_TOKEN', 'SUPABASE_SERVICE_ROLE_KEY', 'ALERT_WEBHOOK_URL'])(
		"refuse %s passé directement par l'environnement",
		(name) => {
			const message = failure({ [name]: 'valeur-directe' });

			expect(message).toContain(`${name}_FILE`);
			expect(message).not.toContain('valeur-directe');
		}
	);

	it('signale un fichier de secret absent sans afficher son contenu', () => {
		const path = files.missing();
		const message = failure({ DISCORD_TOKEN_FILE: path });

		expect(message).toContain('DISCORD_TOKEN_FILE');
		expect(message).not.toContain(path);
	});

	it.each(['pas-une-url-secrete', 'ftp://secrete.example'])(
		"refuse l'URL d'alerte %s sans l'afficher",
		(url) => {
			const message = failure({ ALERT_WEBHOOK_URL_FILE: files.fileWith(url) });

			expect(message).toContain('ALERT_WEBHOOK_URL_FILE');
			expect(message).not.toContain('secrete');
		}
	);

	it('réunit dans une seule erreur les fautes de variables et de secrets', () => {
		const message = failure({
			DISCORD_GUILD_ID: 'x',
			DISCORD_TOKEN_FILE: files.missing(),
			SUPABASE_SERVICE_ROLE_KEY_FILE: files.fileWith(''),
			ALERT_WEBHOOK_URL: 'valeur-directe'
		});

		for (const name of [
			'DISCORD_GUILD_ID',
			'DISCORD_TOKEN_FILE',
			'SUPABASE_SERVICE_ROLE_KEY_FILE',
			'ALERT_WEBHOOK_URL'
		]) {
			expect(message).toContain(name);
		}
	});
});
