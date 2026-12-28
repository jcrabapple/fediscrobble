import { Worker } from 'node:worker_threads';

export const REGEX_EVAL_TIMEOUT_MS = 250;
export const REGEX_EVAL_TOTAL_BUDGET_MS = 1000;
const WORKER_STARTUP_TIMEOUT_MS = 2000;
const MAX_IDLE_WORKERS = 2;
const MAX_ACTIVE_WORKERS = 4;

export type RegexExtractCaptureKey = 'artist' | 'track' | 'album' | 'albumArtist';
export type RegexReplaceFieldKey = 'track' | 'artist' | 'album' | 'album_artist';

export interface ExtractRegexJob {
	mode: 'extract';
	pattern: string;
	flags: string;
	sourceText: string;
}

export interface ReplaceRegexJobItem {
	field: RegexReplaceFieldKey;
	text: string;
	replace: string;
}

export interface ReplaceRegexJob {
	mode: 'replace';
	pattern: string;
	flags: string;
	items: ReplaceRegexJobItem[];
}

export type RegexWorkerJob = ExtractRegexJob | ReplaceRegexJob;

export type RegexWorkerOutcome =
	| {
			status: 'ok';
			groups?: Partial<Record<RegexExtractCaptureKey, string>> | null;
			updates?: Partial<Record<RegexReplaceFieldKey, string>>;
	  }
	| { status: 'timeout' }
	| { status: 'error'; error: string };

interface WorkerReadyMessage {
	type: 'ready';
}

interface WorkerJobSuccessMessage {
	id: number;
	ok: true;
	groups?: Partial<Record<RegexExtractCaptureKey, string>> | null;
	updates?: Partial<Record<RegexReplaceFieldKey, string>>;
}

interface WorkerJobErrorMessage {
	id: number;
	ok: false;
	error: string;
}

type WorkerIncomingMessage = WorkerReadyMessage | WorkerJobSuccessMessage | WorkerJobErrorMessage;

const WORKER_SCRIPT = `'use strict';
const { parentPort } = require('node:worker_threads');
const MAX_CACHE = 500;
const regexCache = new Map();

function getRegex(pattern, flags) {
	const key = flags + String.fromCharCode(0) + pattern;
	let re = regexCache.get(key);
	if (!re) {
		re = new RegExp(pattern, flags);
		if (regexCache.size >= MAX_CACHE) {
			const oldest = regexCache.keys().next().value;
			if (oldest !== undefined) regexCache.delete(oldest);
		}
		regexCache.set(key, re);
	}
	re.lastIndex = 0;
	return re;
}

parentPort.on('message', (job) => {
	try {
		if (job.mode === 'extract') {
			const re = getRegex(job.pattern, job.flags);
			const execRes = re.exec(job.sourceText);
			let groups = null;
			if (execRes && execRes.groups) {
				groups = {};
				if (typeof execRes.groups.artist === 'string') groups.artist = execRes.groups.artist;
				if (typeof execRes.groups.track === 'string') groups.track = execRes.groups.track;
				if (typeof execRes.groups.album === 'string') groups.album = execRes.groups.album;
				if (typeof execRes.groups.albumArtist === 'string') {
					groups.albumArtist = execRes.groups.albumArtist;
				}
			}
			parentPort.postMessage({ id: job.id, ok: true, groups });
			return;
		}

		const globalFlags = job.flags.includes('g') ? job.flags : job.flags + 'g';
		const globalRe = getRegex(job.pattern, globalFlags);
		const updates = {};
		for (const item of job.items) {
			globalRe.lastIndex = 0;
			if (globalRe.test(item.text)) {
				globalRe.lastIndex = 0;
				updates[item.field] = item.text.replace(globalRe, item.replace);
			}
		}
		parentPort.postMessage({ id: job.id, ok: true, updates });
	} catch (err) {
		parentPort.postMessage({
			id: job.id,
			ok: false,
			error: err instanceof Error ? err.message : String(err)
		});
	}
});

parentPort.postMessage({ type: 'ready' });
`;

const idleWorkers: Worker[] = [];
const deadWorkers = new WeakSet<Worker>();
const waitQueue: Array<() => void> = [];
let activeCount = 0;
let nextJobId = 0;
let spawnCount = 0;
let timeoutCount = 0;

export function getEditRuleWorkerStats(): {
	spawnCount: number;
	timeoutCount: number;
	idleCount: number;
	activeCount: number;
} {
	return {
		spawnCount,
		timeoutCount,
		idleCount: idleWorkers.length,
		activeCount
	};
}

function releaseActiveSlot(): void {
	activeCount = Math.max(0, activeCount - 1);
	const next = waitQueue.shift();
	if (next) next();
}

function removeIdleWorker(worker: Worker): void {
	const idx = idleWorkers.indexOf(worker);
	if (idx !== -1) {
		idleWorkers.splice(idx, 1);
	}
}

function spawnReadyWorker(): Promise<Worker> {
	spawnCount += 1;
	return new Promise<Worker>((resolve, reject) => {
		const worker = new Worker(WORKER_SCRIPT, { eval: true });
		let settled = false;

		const cleanupStartup = () => {
			clearTimeout(timer);
			worker.off('message', onMessage);
			worker.off('error', onError);
			worker.off('exit', onExit);
		};

		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			cleanupStartup();
			deadWorkers.add(worker);
			void worker.terminate().catch(() => {});
			reject(new Error('Edit-rule regex worker startup timed out.'));
		}, WORKER_STARTUP_TIMEOUT_MS);

		const onMessage = (msg: WorkerIncomingMessage) => {
			if ('type' in msg && msg.type === 'ready' && !settled) {
				settled = true;
				cleanupStartup();
				worker.on('error', () => {
					deadWorkers.add(worker);
					removeIdleWorker(worker);
				});
				worker.on('exit', () => {
					deadWorkers.add(worker);
					removeIdleWorker(worker);
				});
				worker.unref();
				resolve(worker);
			}
		};

		const onError = (err: Error) => {
			if (settled) return;
			settled = true;
			cleanupStartup();
			deadWorkers.add(worker);
			void worker.terminate().catch(() => {});
			reject(err);
		};

		const onExit = (code: number) => {
			if (settled) return;
			settled = true;
			cleanupStartup();
			deadWorkers.add(worker);
			reject(new Error(`Edit-rule regex worker exited during startup with code ${code}.`));
		};

		worker.on('message', onMessage);
		worker.on('error', onError);
		worker.on('exit', onExit);
	});
}

async function acquireWorker(): Promise<Worker> {
	for (;;) {
		while (idleWorkers.length > 0) {
			const candidate = idleWorkers.pop()!;
			if (!deadWorkers.has(candidate)) {
				activeCount += 1;
				return candidate;
			}
		}
		if (activeCount < MAX_ACTIVE_WORKERS) {
			activeCount += 1;
			try {
				return await spawnReadyWorker();
			} catch (err) {
				releaseActiveSlot();
				throw err;
			}
		}
		await new Promise<void>((resolve) => waitQueue.push(resolve));
	}
}

function releaseWorker(worker: Worker, healthy: boolean): void {
	if (healthy && !deadWorkers.has(worker) && idleWorkers.length < MAX_IDLE_WORKERS) {
		idleWorkers.push(worker);
	} else {
		deadWorkers.add(worker);
		void worker.terminate().catch(() => {});
	}
	releaseActiveSlot();
}

function runJobOnWorker(
	worker: Worker,
	jobId: number,
	job: RegexWorkerJob,
	timeoutMs: number
): Promise<RegexWorkerOutcome> {
	return new Promise<RegexWorkerOutcome>((resolve) => {
		let settled = false;

		const cleanup = () => {
			clearTimeout(timer);
			worker.off('message', onMessage);
			worker.off('error', onError);
			worker.off('exit', onExit);
		};

		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			cleanup();
			timeoutCount += 1;
			deadWorkers.add(worker);
			void worker.terminate().catch(() => {});
			resolve({ status: 'timeout' });
		}, timeoutMs);

		const onMessage = (msg: WorkerIncomingMessage) => {
			if (settled || !('id' in msg) || msg.id !== jobId) return;
			settled = true;
			cleanup();
			if (msg.ok) {
				resolve({ status: 'ok', groups: msg.groups, updates: msg.updates });
			} else {
				resolve({ status: 'error', error: msg.error });
			}
		};

		const onError = (err: Error) => {
			if (settled) return;
			settled = true;
			cleanup();
			deadWorkers.add(worker);
			void worker.terminate().catch(() => {});
			resolve({ status: 'error', error: err.message });
		};

		const onExit = (code: number) => {
			if (settled) return;
			settled = true;
			cleanup();
			deadWorkers.add(worker);
			resolve({ status: 'error', error: `Worker exited with code ${code}` });
		};

		worker.on('message', onMessage);
		worker.on('error', onError);
		worker.on('exit', onExit);
		worker.postMessage({ id: jobId, ...job });
	});
}

export class EditRuleWorkerLease {
	private worker: Worker | null = null;
	private released = false;

	async run(job: RegexWorkerJob, timeoutMs = REGEX_EVAL_TIMEOUT_MS): Promise<RegexWorkerOutcome> {
		if (this.released) {
			throw new Error('Cannot run job on a released EditRuleWorkerLease.');
		}
		if (!this.worker || deadWorkers.has(this.worker)) {
			this.worker = await acquireWorker();
		}
		const worker = this.worker;
		const jobId = ++nextJobId;
		const outcome = await runJobOnWorker(worker, jobId, job, timeoutMs);
		if (outcome.status !== 'ok') {
			this.worker = null;
			deadWorkers.add(worker);
			void worker.terminate().catch(() => {});
			releaseActiveSlot();
		}
		return outcome;
	}

	release(): void {
		if (this.released) return;
		this.released = true;
		if (this.worker) {
			const worker = this.worker;
			this.worker = null;
			releaseWorker(worker, !deadWorkers.has(worker));
		}
	}
}
