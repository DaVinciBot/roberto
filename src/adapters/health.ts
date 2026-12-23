/*
 * Sonde de vie : `/health` répond 200 ou 503, sans rien dire d'autre. L'URL reçue
 * n'est ni renvoyée ni journalisée.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

/** Une sonde tient en quelques octets : tout ce qui traîne est coupé. */
const TIMEOUT_MS = 5_000;

export interface HealthServer {
	/** Rejette si le port est pris. */
	listen(): Promise<void>;
	/** Coupe les connexions ouvertes. Sans effet s'il n'écoute pas. */
	close(): Promise<void>;
	/** Port écouté, utile quand 0 a été demandé. */
	port(): number | undefined;
}

function status(request: IncomingMessage, isReady: () => boolean): number {
	const [path] = (request.url ?? '').split('?', 1);
	if (path !== '/health') {
		return 404;
	}
	if (request.method !== 'GET' && request.method !== 'HEAD') {
		return 405;
	}
	try {
		return isReady() ? 200 : 503;
	} catch {
		return 503;
	}
}

export function createHealthServer(port: number, isReady: () => boolean): HealthServer {
	const options = {
		headersTimeout: TIMEOUT_MS,
		requestTimeout: TIMEOUT_MS,
		// 30 s par défaut : les délais ci-dessus ne seraient vus qu'à ce rythme.
		connectionsCheckingInterval: 1_000
	};
	const server = createServer(options, (request: IncomingMessage, response: ServerResponse) => {
		response.writeHead(status(request, isReady), {
			'Cache-Control': 'no-store',
			'Content-Length': '0'
		});
		response.end();
	});

	return {
		listen: () =>
			new Promise((resolve, reject) => {
				server.once('error', reject);
				server.listen(port, () => {
					server.off('error', reject);
					resolve();
				});
			}),
		close: () =>
			new Promise((resolve, reject) => {
				if (!server.listening) {
					resolve();
					return;
				}
				server.close((error) => {
					if (error) {
						reject(error);
					} else {
						resolve();
					}
				});
				server.closeAllConnections();
			}),
		port() {
			const address = server.address();
			return typeof address === 'object' ? address?.port : undefined;
		}
	};
}
