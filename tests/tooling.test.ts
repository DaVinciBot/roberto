import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** Les lignes utiles : un réglage mis en commentaire ne compte pas. */
function read(path: string): string {
	return readFileSync(path, 'utf8')
		.split(/\r?\n/)
		.filter((line) => !line.trimStart().startsWith('#'))
		.join('\n');
}

const nvmrc = readFileSync('.nvmrc', 'utf8').trim();

describe('outillage', () => {
	it('épingle la même version de Node partout', () => {
		expect(nvmrc).toMatch(/^26\.\d+\.\d+$/);
		const images = [...read('Dockerfile').matchAll(/^FROM (node:\S+)/gm)].map((from) => from[1]);
		const [first] = images;

		expect(images).toHaveLength(2);
		expect(first).toMatch(new RegExp(`^node:${nvmrc}-trixie-slim@sha256:[0-9a-f]{64}$`));
		expect(new Set(images).size).toBe(1);
	});

	it('garde la même version majeure pour Node et ses types', () => {
		const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
			engines: { node: string };
			devDependencies: { '@types/node': string };
		};
		const major = (version: string) => /\d+/.exec(version)?.[0];
		const runtime = major(nvmrc);

		expect(major(pkg.engines.node)).toBe(runtime);
		expect(major(pkg.devDependencies['@types/node'])).toBe(runtime);
	});
});

describe('image', () => {
	const dockerfile = read('Dockerfile');
	const runtime = dockerfile.slice(dockerfile.lastIndexOf('\nFROM '));

	it('tire la version de pnpm de package.json', () => {
		expect(dockerfile).toContain('packageManager');
		expect(dockerfile).not.toMatch(/pnpm@\d/);
	});

	it("garde le jeton npm hors de l'image finale", () => {
		expect(dockerfile).toContain('--mount=type=secret,id=npm_token,env=NPM_TOKEN');
		expect(dockerfile).not.toMatch(/^(ARG|ENV) .*TOKEN/m);
		expect(runtime).not.toMatch(/npmrc|npm_token/);
	});

	it('tourne sans root et se sonde sans shell', () => {
		expect(runtime).toMatch(/^USER 1000$/m);
		expect(runtime).toMatch(/^HEALTHCHECK [^\n]*\\\n\s*CMD \["node", /m);
		expect(runtime).toContain('CMD ["node", "dist/main.js"]');
	});
});

describe.each(['staging', 'prod'])('déploiement %s', (environment) => {
	const compose = read(`deploy/${environment}/docker-compose.yml`);

	it.each([
		'read_only: true',
		"tmpfs: ['/tmp:rw,noexec,nosuid,nodev,size=16m']",
		'cap_drop: [ALL]',
		"security_opt: ['no-new-privileges:true']",
		'mem_limit: 512m',
		'pids_limit: 100'
	])('durcit le conteneur : %s', (setting) => {
		expect(compose).toContain(`\n    ${setting}\n`);
	});

	it('force le mode production, quel que soit le .env', () => {
		expect(compose).toContain('\n      NODE_ENV: production\n');
	});

	it('monte les quatre secrets dans le service', () => {
		expect(compose).toContain(
			'\n    secrets: [discord_token, supabase_service_role_key, alert_webhook_url, notion_token]\n'
		);
	});

	it('se laisse mettre à jour par Watchtower', () => {
		expect(compose).toContain(
			"\n    labels:\n      - 'com.centurylinklabs.watchtower.enable=true'\n"
		);
	});

	it('rejoint Caddy par le réseau web', () => {
		expect(compose).toContain('\n    networks:\n      - web\n');
		expect(compose).toContain('\nnetworks:\n  web:\n    external: true');
	});

	it('ne publie aucun port', () => {
		expect(compose).not.toMatch(/\bports:/);
	});

	it('laisse au bot le temps de sa sortie forcée', () => {
		const shutdown = /SHUTDOWN_TIMEOUT_MS = ([\d_]+)/.exec(readFileSync('src/app.ts', 'utf8'));
		const grace = /stop_grace_period: (\d+)s/.exec(compose);

		expect(Number(grace?.[1]) * 1000).toBeGreaterThan(Number(shutdown?.[1]?.replace('_', '')));
	});

	it.each(['discord_token', 'supabase_service_role_key', 'alert_webhook_url', 'notion_token'])(
		'passe le secret %s par un fichier',
		(secret) => {
			expect(compose).toContain(`${secret.toUpperCase()}_FILE: /run/secrets/${secret}\n`);
			expect(compose).toContain(`file: ./secrets/${secret}\n`);
		}
	);

	it("journalise sous le nom de l'environnement", () => {
		expect(compose).toContain(`tag: roberto-${environment}`);
	});
});

/** Les blocs qui entourent chaque `reverse_proxy`, du plus proche au plus lointain. */
function blocksAroundProxies(caddyfile: string): string[][] {
	const open: string[] = [];
	const around: string[][] = [];
	for (const line of caddyfile.split('\n').map((raw) => raw.trim())) {
		if (line.startsWith('reverse_proxy')) {
			around.push([...open].reverse());
		}
		if (line.endsWith('{')) {
			open.push(line.slice(0, -1).trim());
		} else if (line === '}') {
			open.pop();
		}
	}
	return around;
}

describe('Caddy', () => {
	it('ne relaie vers le bot que sous `handle /health`', () => {
		const around = blocksAroundProxies(read('deploy/Caddyfile.snippet'));

		expect(around).toHaveLength(2);
		for (const [closest] of around) {
			expect(closest).toBe('handle /health');
		}
	});
});

describe('workflows', () => {
	const workflows = readdirSync('.github/workflows').map((name) =>
		read(`.github/workflows/${name}`)
	);

	it('ne transmet aucun secret en bloc', () => {
		expect(workflows.join('\n')).not.toContain('secrets: inherit');
	});

	it('appelle une seule version des workflows partagés', () => {
		const calls = workflows.join('\n').matchAll(/shared-workflows\/\S+@(\S+)/g);

		expect(new Set([...calls].map((call) => call[1])).size).toBe(1);
	});

	it('déploie la production à la main seulement', () => {
		const automatic = read('.github/workflows/container.yml');

		expect(automatic).not.toContain('environment: prod');
		expect(read('.github/workflows/deploy.yml')).not.toMatch(/^ {2}(push|pull_request|schedule):/m);
	});
});

describe('CI', () => {
	it('tourne aussi pour un changement de documentation, testée elle aussi', () => {
		expect(read('.github/workflows/ci.yml')).not.toMatch(/paths(-ignore)?:/);
	});

	it('ne propose pas de choisir une image, que Watchtower ignorerait', () => {
		expect(read('.github/workflows/deploy.yml')).not.toContain('image_tag');
	});
});
