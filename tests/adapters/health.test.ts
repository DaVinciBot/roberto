import { connect, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createHealthServer } from '../../src/adapters/health.js';

const open: { close(): Promise<void> }[] = [];
const sockets: Socket[] = [];

async function start(isReady: () => boolean = () => true) {
	const server = createHealthServer(0, isReady);
	open.push(server);
	await server.listen();
	const port = server.port() ?? 0;
	const get = (path: string, method = 'GET') =>
		fetch(`http://127.0.0.1:${String(port)}${path}`, { method });
	return { server, port, get };
}

/** Connexion brute, restée ouverte après ce qu'on y envoie. */
async function raw(port: number, sent: string) {
	const socket = connect(port, '127.0.0.1');
	sockets.push(socket);
	let received = '';
	socket.on('data', (chunk) => {
		received += String(chunk);
	});
	socket.on('error', () => undefined);
	const closed = new Promise<void>((resolve) => socket.once('close', resolve));
	await new Promise<void>((resolve) => socket.once('connect', resolve));
	socket.write(sent);
	return { closed, received: () => received };
}

afterEach(async () => {
	for (const socket of sockets.splice(0)) {
		socket.destroy();
	}
	await Promise.all(open.splice(0).map((server) => server.close()));
});

describe('createHealthServer : réponses', () => {
	it.each(['GET', 'HEAD'])('répond à %s /health selon `isReady`, corps vide', async (method) => {
		let ready = true;
		const { get } = await start(() => ready);

		const up = await get('/health', method);
		ready = false;
		const down = await get('/health', method);

		expect([up.status, down.status]).toEqual([200, 503]);
		expect([await up.text(), await down.text()]).toEqual(['', '']);
		expect(up.headers.get('cache-control')).toBe('no-store');
		expect(down.headers.get('cache-control')).toBe('no-store');
	});

	it("n'ajoute aucun en-tête qui identifie le serveur", async () => {
		const { get } = await start();

		const names = [...(await get('/health')).headers.keys()];

		expect(names.filter((name) => !['connection', 'keep-alive', 'date'].includes(name))).toEqual([
			'cache-control',
			'content-length'
		]);
	});

	it('ignore la chaîne de requête', async () => {
		const { get } = await start();

		expect((await get('/health?a=1&b=/x')).status).toBe(200);
	});

	it.each(['/', '/health/', '/healthz', '/HEALTH', '/x?/health'])(
		'répond 404 à %s, sans corps',
		async (path) => {
			const { get } = await start();

			const response = await get(path);

			expect(response.status).toBe(404);
			expect(await response.text()).toBe('');
		}
	);

	it.each(['POST', 'PUT', 'DELETE', 'OPTIONS'])('répond 405 à %s /health', async (method) => {
		const { get } = await start();

		expect((await get('/health', method)).status).toBe(405);
	});

	it('répond 503 si `isReady` lève', async () => {
		const { get } = await start(() => {
			throw new Error();
		});

		expect((await get('/health')).status).toBe(503);
	});
});

describe('createHealthServer : écoute', () => {
	it('rejette si le port est pris', async () => {
		const { port } = await start();

		await expect(createHealthServer(port, () => true).listen()).rejects.toHaveProperty(
			'code',
			'EADDRINUSE'
		);
	});

	it('se ferme sans attendre les connexions restées ouvertes', async () => {
		const { server, port } = await start();
		const idle = await raw(port, 'GET /health HTTP/1.1\r\nHost: x\r\n\r\n');
		const partial = await raw(port, 'GET /health HTTP/1.1\r\n');
		await expect.poll(idle.received).toContain('200');

		await server.close();

		await Promise.all([idle.closed, partial.closed]);
		expect(server.port()).toBeUndefined();
	});

	it('se ferme même sans avoir écouté, ou déjà fermée', async () => {
		const server = createHealthServer(0, () => true);

		await server.close();
		await server.listen();
		await server.close();

		await expect(server.close()).resolves.toBeUndefined();
	});

	it('coupe une requête dont les en-têtes traînent', { timeout: 10_000 }, async () => {
		const { port } = await start();

		const slow = await raw(port, 'GET /health HTTP/1.1\r\n');

		await slow.closed;
		expect(slow.received()).toContain('408');
	});
});
