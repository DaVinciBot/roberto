/* Point d'entrée : environnement, vraies dépendances, signaux et code de sortie. */

import { createAlerter } from './adapters/alerts.js';
import { createHealthServer } from './adapters/health.js';
import { createAlertStore } from './adapters/supabase/alertStore.js';
import { createAuditLog } from './adapters/supabase/audit.js';
import { createSupabase } from './adapters/supabase/client.js';
import { createApp, isConnected, type App } from './app.js';
import { loadConfig } from './core/config.js';
import { createLogger } from './core/logger.js';
import { createClient } from './discord/client.js';
import { loadDevelopmentEnv, logStartupFailure } from './environment.js';
import { loadModules } from './modules.js';
import { createReporter } from './reporting.js';
import { buildModules } from './wiring.js';

function assemble(): App {
	loadDevelopmentEnv(process.env);
	const config = loadConfig(process.env);
	const logger = createLogger(config.logLevel);
	const now = () => new Date();
	const supabase = createSupabase(config.supabase);
	const store = createAlertStore(supabase);
	const reporter = createReporter(
		createAlerter(config.alertWebhookUrl, { store, logger, fetch, now }),
		logger
	);
	const audit = createAuditLog(supabase, { alerter: reporter.alerter, logger });
	const { modules, i18n } = loadModules((deps) => buildModules(config, deps), {
		alerter: reporter.alerter,
		audit,
		now,
		logger
	});
	const client = createClient(modules);
	return createApp(config, {
		modules,
		i18n,
		logger,
		reporter,
		client,
		health: createHealthServer(config.port, () => isConnected(client)),
		now,
		exit: (code) => process.exit(code)
	});
}

function run(app: App): void {
	// `on` et non `once` : un second signal ne doit pas tuer l'arrêt en cours.
	for (const signal of ['SIGINT', 'SIGTERM'] as const) {
		process.on(signal, () => void app.stop());
	}
	process.on('unhandledRejection', (error) => void app.crash('process/unhandledRejection', error));
	process.on('uncaughtException', (error) => void app.crash('process/uncaughtException', error));
	void app.start();
}

try {
	run(assemble());
} catch (error) {
	// Rien n'est encore ouvert : le processus finit seul, journal écrit.
	logStartupFailure(createLogger('info'), error);
	process.exitCode = 1;
}
