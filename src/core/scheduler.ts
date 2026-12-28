/*
 * Tâches périodiques. La forme d'une tâche est redite ici, au plus court, pour
 * que `core/` n'importe rien de Discord.
 */

import { ConfigError } from './errors.js';

/** Au-delà, Node ramène le délai d'un minuteur à 1 ms. */
const MAX_DELAY_MS = 2 ** 31 - 1;

interface Job {
	readonly name: string;
	readonly everyMs: number;
	run(now: Date): Promise<void>;
}

export interface Scheduler {
	start(): void;
	/** Définitif. Attend les tâches en cours. */
	stop(): Promise<void>;
}

function validate(jobs: readonly Job[]): void {
	const names = new Set<string>();
	for (const { name, everyMs } of jobs) {
		if (name.trim() === '') {
			throw new ConfigError('tâche planifiée : nom vide');
		}
		if (names.has(name)) {
			throw new ConfigError(`${name} : tâche planifiée déclarée deux fois`);
		}
		names.add(name);
		if (!Number.isInteger(everyMs) || everyMs <= 0 || everyMs > MAX_DELAY_MS) {
			throw new ConfigError(
				`${name} : l'intervalle doit être un entier de 1 à ${String(MAX_DELAY_MS)} ms`
			);
		}
	}
}

/**
 * Chaque tâche part un intervalle après `start`, puis à chaque intervalle, sauf
 * si elle tourne encore.
 *
 * @throws {ConfigError} à la création, si un nom ou un intervalle est invalide.
 */
export function createScheduler(
	jobs: readonly Job[],
	deps: { now: () => Date; onError: (job: string, error: unknown) => void }
): Scheduler {
	validate(jobs);
	const timers: NodeJS.Timeout[] = [];
	const running = new Map<string, Promise<void>>();
	let stopped = false;

	async function execute(job: Job): Promise<void> {
		try {
			await job.run(deps.now());
		} catch (error) {
			try {
				deps.onError(job.name, error);
			} catch {
				// Plus personne à prévenir : les tâches suivantes passent d'abord.
			}
		}
	}

	function tick(job: Job): void {
		if (!running.has(job.name)) {
			const run = execute(job).finally(() => running.delete(job.name));
			running.set(job.name, run);
		}
	}

	return {
		start() {
			if (stopped || timers.length > 0) {
				return;
			}
			for (const job of jobs) {
				timers.push(
					setInterval(() => {
						tick(job);
					}, job.everyMs)
				);
			}
		},
		async stop() {
			stopped = true;
			for (const timer of timers.splice(0)) {
				clearInterval(timer);
			}
			await Promise.all(running.values());
		}
	};
}
