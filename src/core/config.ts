import { z } from 'zod';
import { ConfigError } from './errors.js';
import { readSecret } from './secrets.js';

export interface Config {
	readonly port: number;
	readonly logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug';
	readonly discord: {
		token: string;
		guildId: string;
		bureauRoleId: string;
	};
	readonly supabase: { url: string; serviceRoleKey: string };
	readonly alertWebhookUrl: string;
	/** Absent : le module des tâches est désactivé. */
	readonly tasks?: TasksConfig;
}

export interface TasksConfig {
	readonly notionToken: string;
	/** Sources de données Notion des tâches et des pôles. */
	readonly tasksSourceId: string;
	readonly polesSourceId: string;
	/** Catégories Discord où un tableau peut être posé. */
	readonly boardCategoryIds: readonly string[];
}

const PORT_MESSAGE = 'doit être un entier entre 1 et 65535';
const URL_MESSAGE = 'doit être une URL https (http : boucle locale seulement)';
const UUID = /^(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;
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

const notionId = z
	.string({ error: 'variable requise' })
	.regex(UUID, 'doit être un identifiant Notion (UUID)');

const splitList = (value: string): string[] =>
	value
		.split(',')
		.map((item) => item.trim())
		.filter((item) => item !== '');

const discordIdList = z
	.string({ error: 'variable requise' })
	.refine((value) => {
		const ids = splitList(value);
		return ids.length > 0 && ids.every((id) => discordId.safeParse(id).success);
	}, 'doit lister des identifiants Discord séparés par des virgules')
	.transform(splitList);

const tasksSchema = z.object({
	NOTION_TASKS_SOURCE_ID: notionId,
	NOTION_POLES_SOURCE_ID: notionId,
	TASK_BOARD_CATEGORY_IDS: discordIdList
});

/** L'une d'elles suffit à demander le module : les autres deviennent requises. */
const TASK_VARIABLES = ['NOTION_TOKEN', 'NOTION_TOKEN_FILE', ...Object.keys(tasksSchema.shape)];

const envSchema = z.object({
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

const describeIssues = (error: z.ZodError | undefined): string[] =>
	(error?.issues ?? []).map((issue) => `${issue.path.join('.')} : ${issue.message}`);

/** Le bloc des tâches, ou rien s'il manque entier. Les fautes vont dans `problems`. */
function loadTasks(source: NodeJS.ProcessEnv, problems: string[]): TasksConfig | undefined {
	if (TASK_VARIABLES.every((name) => source[name] === undefined)) {
		return undefined;
	}
	const parsed = tasksSchema.safeParse(source);
	problems.push(...describeIssues(parsed.error));
	const notionToken = requireSecret(source, 'NOTION_TOKEN', problems);
	if (!parsed.success) {
		return undefined;
	}
	return {
		notionToken,
		tasksSourceId: parsed.data.NOTION_TASKS_SOURCE_ID,
		polesSourceId: parsed.data.NOTION_POLES_SOURCE_ID,
		boardCategoryIds: parsed.data.TASK_BOARD_CATEGORY_IDS
	};
}

/**
 * Valide l'environnement au démarrage.
 *
 * @throws {ConfigError} dont le message liste toutes les variables fautives.
 */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
	const source = withoutEmptyValues(env);
	const parsed = envSchema.safeParse(source);
	const problems = describeIssues(parsed.error);

	const token = requireSecret(source, 'DISCORD_TOKEN', problems);
	const serviceRoleKey = requireSecret(source, 'SUPABASE_SERVICE_ROLE_KEY', problems);
	const alertWebhookUrl = requireSecret(source, 'ALERT_WEBHOOK_URL', problems);
	if (alertWebhookUrl !== '' && !isSecureUrl(alertWebhookUrl)) {
		problems.push(`ALERT_WEBHOOK_URL_FILE : le contenu ${URL_MESSAGE}`);
	}
	const tasks = loadTasks(source, problems);

	if (!parsed.success || problems.length > 0) {
		const list = problems.map((problem) => `  - ${problem}`).join('\n');
		throw new ConfigError(`Configuration invalide :\n${list}`);
	}

	const values = parsed.data;
	return {
		port: values.PORT,
		logLevel: values.LOG_LEVEL,
		discord: {
			token,
			guildId: values.DISCORD_GUILD_ID,
			bureauRoleId: values.DISCORD_BUREAU_ROLE_ID
		},
		supabase: { url: values.SUPABASE_URL, serviceRoleKey },
		alertWebhookUrl,
		...(tasks && { tasks })
	};
}
