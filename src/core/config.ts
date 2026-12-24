import { z } from 'zod';
import { ConfigError } from './errors.js';
import { readSecret } from './secrets.js';

export interface Config {
	readonly nodeEnv: 'development' | 'test' | 'production';
	readonly port: number;
	readonly logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug';
	readonly discord: {
		token: string;
		applicationId: string;
		guildId: string;
		bureauRoleId: string;
	};
	readonly supabase: { url: string; serviceRoleKey: string };
	readonly alertWebhookUrl: string;
}

const PORT_MESSAGE = 'doit être un entier entre 1 et 65535';
const URL_MESSAGE = 'doit être une URL https (http : boucle locale seulement)';
/** Sans chiffrement, un secret ne doit pas quitter la machine. */
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function isSecureUrl(value: string): boolean {
	const url = URL.parse(value);
	return (
		url?.protocol === 'https:' || (url?.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))
	);
}

const secureUrl = z.string({ error: 'variable requise' }).refine(isSecureUrl, URL_MESSAGE);

const discordId = z
	.string({ error: 'variable requise' })
	.regex(/^\d{17,20}$/, 'doit être un identifiant Discord (17 à 20 chiffres)');

const envSchema = z.object({
	NODE_ENV: z
		.enum(['development', 'test', 'production'], {
			error: 'doit valoir development, test ou production'
		})
		.default('development'),
	PORT: z.coerce
		.number({ error: PORT_MESSAGE })
		.int(PORT_MESSAGE)
		.min(1, PORT_MESSAGE)
		.max(65535, PORT_MESSAGE)
		.default(3000),
	LOG_LEVEL: z
		.enum(['fatal', 'error', 'warn', 'info', 'debug'], {
			error: 'doit valoir fatal, error, warn, info ou debug'
		})
		.default('info'),
	DISCORD_APPLICATION_ID: discordId,
	DISCORD_GUILD_ID: discordId,
	DISCORD_BUREAU_ROLE_ID: discordId,
	SUPABASE_URL: secureUrl
});

/** Une variable laissée vide (`FOO=`) vaut une variable absente. */
function withoutEmptyValues(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	return Object.fromEntries(
		Object.entries(env).filter(([, value]) => value !== undefined && value.trim() !== '')
	);
}

/** Note les fautes au lieu de lever, pour les réunir avec les autres. */
function requireSecret(env: NodeJS.ProcessEnv, name: string, problems: string[]): string {
	if (env[name] !== undefined) {
		problems.push(`${name} : secret interdit dans l'environnement, utiliser ${name}_FILE`);
	}
	try {
		const secret = readSecret(env, name);
		if (secret !== undefined) {
			return secret;
		}
		problems.push(`${name}_FILE : variable requise`);
	} catch (error) {
		if (!(error instanceof ConfigError)) {
			throw error;
		}
		problems.push(error.message);
	}
	return '';
}

/**
 * Valide l'environnement au démarrage.
 *
 * @throws {ConfigError} dont le message liste toutes les variables fautives.
 */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
	const source = withoutEmptyValues(env);
	const parsed = envSchema.safeParse(source);
	const problems = (parsed.error?.issues ?? []).map(
		(issue) => `${issue.path.join('.')} : ${issue.message}`
	);

	const token = requireSecret(source, 'DISCORD_TOKEN', problems);
	const serviceRoleKey = requireSecret(source, 'SUPABASE_SERVICE_ROLE_KEY', problems);
	const alertWebhookUrl = requireSecret(source, 'ALERT_WEBHOOK_URL', problems);
	if (alertWebhookUrl !== '' && !isSecureUrl(alertWebhookUrl)) {
		problems.push(`ALERT_WEBHOOK_URL_FILE : le contenu ${URL_MESSAGE}`);
	}

	if (!parsed.success || problems.length > 0) {
		const list = problems.map((problem) => `  - ${problem}`).join('\n');
		throw new ConfigError(`Configuration invalide :\n${list}`);
	}

	const values = parsed.data;
	return {
		nodeEnv: values.NODE_ENV,
		port: values.PORT,
		logLevel: values.LOG_LEVEL,
		discord: {
			token,
			applicationId: values.DISCORD_APPLICATION_ID,
			guildId: values.DISCORD_GUILD_ID,
			bureauRoleId: values.DISCORD_BUREAU_ROLE_ID
		},
		supabase: { url: values.SUPABASE_URL, serviceRoleKey },
		alertWebhookUrl
	};
}
