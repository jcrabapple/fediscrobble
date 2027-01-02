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

export interface BatchSampleRow {
	artist: string;
	track: string;
	album: string;
	album_artist: string;
}

export interface BatchExactRule {
	id: string;
	kind: 'exact';
	match_artist: string | null;
	match_track: string | null;
	match_album: string | null;
	replace_artist: string | null;
	replace_track: string | null;
	replace_album: string | null;
	replace_album_artist: string | null;
	stop_after_match: boolean;
}

export interface BatchRegexExtractRule {
	id: string;
	kind: 'regex_extract';
	pattern: string;
	flags: string;
	extract_source_field: 'track' | 'artist' | 'album' | 'combined';
	stop_after_match: boolean;
}

export interface BatchRegexReplaceRule {
	id: string;
	kind: 'regex_replace';
	pattern: string;
	flags: string;
	regex_fields: RegexReplaceFieldKey[];
	replace_artist: string | null;
	replace_track: string | null;
	replace_album: string | null;
	replace_album_artist: string | null;
	stop_after_match: boolean;
}

export type BatchWorkerRule = BatchExactRule | BatchRegexExtractRule | BatchRegexReplaceRule;

export interface BatchRegexJob {
	mode: 'batch';
	rules: BatchWorkerRule[];
	rows: BatchSampleRow[];
	maxFieldLen: number;
}

export interface BatchRowResult {
	after: BatchSampleRow;
	appliedRuleIds: string[];
}

export type RegexWorkerJob = ExtractRegexJob | ReplaceRegexJob | BatchRegexJob;

export type RegexWorkerOutcome =
	| {
			status: 'ok';
			groups?: Partial<Record<RegexExtractCaptureKey, string>> | null;
			updates?: Partial<Record<RegexReplaceFieldKey, string>>;
			results?: BatchRowResult[];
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
	results?: BatchRowResult[];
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

const BRACKET_GROUP_RE = /\\s*[([][^()[\\]]+[)\\]]/g;
const EDITION_KEYWORD_RE =
	/\\b(?:remaster(?:ed)?|deluxe|expanded|anniversary|bonus|explicit|clean|edition|mono|stereo)\\b/i;
const DASH_EDITION_RE =
	/\\s*-\\s*(?:\\d{4}\\s+)?(?:remaster(?:ed)?|deluxe|expanded|anniversary|bonus\\s+track|explicit|single|ep)\\b.*$/i;

function stripEditionSuffixes(raw) {
	const bounded = raw
		.trim()
		.slice(0, 500)
		.replace(/（/g, '(')
		.replace(/）/g, ')')
		.replace(/【/g, '[')
		.replace(/】/g, ']');
	const withoutBrackets = bounded.replace(BRACKET_GROUP_RE, (match) =>
		EDITION_KEYWORD_RE.test(match) ? '' : match
	);
	return withoutBrackets.replace(DASH_EDITION_RE, '').replace(/\\s+/g, ' ').trim();
}

function normalizeKeyPart(raw) {
	const stripped = stripEditionSuffixes(raw);
	const unicodeClean = stripped
		.normalize('NFKC')
		.toLowerCase()
		.normalize('NFD')
		.replace(/[\\u0300-\\u036f]/g, '')
		.normalize('NFC')
		.replace(/[^\\p{L}\\p{M}\\p{N}]+/gu, ' ')
		.trim();
	if (unicodeClean.length > 0) {
		return unicodeClean;
	}
	return stripped.toLowerCase().replace(/\\s+/g, ' ').trim();
}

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

function runBatchJob(job) {
	const maxFieldLen = job.maxFieldLen;
	const compiledRules = [];
	for (const rule of job.rules) {
		if (rule.kind === 'exact') {
			compiledRules.push(rule);
		} else if (rule.kind === 'regex_extract') {
			try {
				compiledRules.push({
					id: rule.id,
					kind: 'regex_extract',
					extract_source_field: rule.extract_source_field,
					stop_after_match: rule.stop_after_match,
					re: getRegex(rule.pattern, rule.flags)
				});
			} catch {
				// Skip invalid regex rule
			}
		} else if (rule.kind === 'regex_replace') {
			try {
				const globalFlags = rule.flags.includes('g') ? rule.flags : rule.flags + 'g';
				compiledRules.push({
					id: rule.id,
					kind: 'regex_replace',
					regex_fields: rule.regex_fields,
					replace_artist: rule.replace_artist,
					replace_track: rule.replace_track,
					replace_album: rule.replace_album,
					replace_album_artist: rule.replace_album_artist,
					stop_after_match: rule.stop_after_match,
					globalRe: getRegex(rule.pattern, globalFlags)
				});
			} catch {
				// Skip invalid regex rule
			}
		}
	}

	const results = new Array(job.rows.length);
	for (let r = 0; r < job.rows.length; r += 1) {
		const row = job.rows[r];
		const current = {
			artist: row.artist,
			track: row.track,
			album: row.album,
			album_artist: row.album_artist
		};
		const appliedRuleIds = [];

		for (let i = 0; i < compiledRules.length; i += 1) {
			const rule = compiledRules[i];
			let ruleMatched = false;

			if (rule.kind === 'exact') {
				const curArtistKey = normalizeKeyPart(current.artist);
				const curTrackKey = normalizeKeyPart(current.track);
				const curAlbumKey = current.album ? normalizeKeyPart(current.album) : '';
				if (
					curArtistKey === rule.match_artist &&
					curTrackKey === rule.match_track &&
					(!rule.match_album || curAlbumKey === rule.match_album)
				) {
					let changed = false;
					if (rule.replace_artist && rule.replace_artist.trim()) {
						const next = rule.replace_artist.trim().slice(0, maxFieldLen);
						if (next !== current.artist) {
							current.artist = next;
							changed = true;
						}
					}
					if (rule.replace_track && rule.replace_track.trim()) {
						const next = rule.replace_track.trim().slice(0, maxFieldLen);
						if (next !== current.track) {
							current.track = next;
							changed = true;
						}
					}
					if (rule.replace_album !== null) {
						const next = rule.replace_album.trim().slice(0, maxFieldLen);
						if (next !== current.album) {
							current.album = next;
							changed = true;
						}
					}
					if (rule.replace_album_artist !== null) {
						const next = rule.replace_album_artist.trim().slice(0, maxFieldLen);
						if (next !== current.album_artist) {
							current.album_artist = next;
							changed = true;
						}
					}
					if (changed) {
						ruleMatched = true;
					}
				}
			} else if (rule.kind === 'regex_extract') {
				const sourceText =
					rule.extract_source_field === 'artist'
						? current.artist
						: rule.extract_source_field === 'album'
							? current.album
							: rule.extract_source_field === 'combined'
								? current.artist + ' — ' + current.track
								: current.track;
				rule.re.lastIndex = 0;
				const execRes = rule.re.exec(sourceText);
				if (execRes && execRes.groups) {
					const groups = execRes.groups;
					let changed = false;
					if (typeof groups.artist === 'string' && groups.artist.trim()) {
						const next = groups.artist.trim().slice(0, maxFieldLen);
						if (next !== current.artist) {
							current.artist = next;
							changed = true;
						}
					}
					if (typeof groups.track === 'string' && groups.track.trim()) {
						const next = groups.track.trim().slice(0, maxFieldLen);
						if (next !== current.track) {
							current.track = next;
							changed = true;
						}
					}
					if (typeof groups.album === 'string') {
						const next = groups.album.trim().slice(0, maxFieldLen);
						if (next !== current.album) {
							current.album = next;
							changed = true;
						}
					}
					if (typeof groups.albumArtist === 'string') {
						const next = groups.albumArtist.trim().slice(0, maxFieldLen);
						if (next !== current.album_artist) {
							current.album_artist = next;
							changed = true;
						}
					}
					if (changed) {
						ruleMatched = true;
					}
				}
			} else if (rule.kind === 'regex_replace') {
				const globalRe = rule.globalRe;
				let changed = false;
				for (let f = 0; f < rule.regex_fields.length; f += 1) {
					const field = rule.regex_fields[f];
					if (field === 'track') {
						const text = current.track;
						globalRe.lastIndex = 0;
						if (globalRe.test(text)) {
							globalRe.lastIndex = 0;
							const next = text
								.replace(globalRe, rule.replace_track ?? '')
								.replace(/\\s+/g, ' ')
								.trim();
							if (next && next !== current.track) {
								current.track = next.slice(0, maxFieldLen);
								changed = true;
							}
						}
					} else if (field === 'artist') {
						const text = current.artist;
						globalRe.lastIndex = 0;
						if (globalRe.test(text)) {
							globalRe.lastIndex = 0;
							const next = text
								.replace(globalRe, rule.replace_artist ?? '')
								.replace(/\\s+/g, ' ')
								.trim();
							if (next && next !== current.artist) {
								current.artist = next.slice(0, maxFieldLen);
								changed = true;
							}
						}
					} else if (field === 'album' && current.album) {
						const text = current.album;
						globalRe.lastIndex = 0;
						if (globalRe.test(text)) {
							globalRe.lastIndex = 0;
							const next = text
								.replace(globalRe, rule.replace_album ?? '')
								.replace(/\\s+/g, ' ')
								.trim();
							if (next !== current.album) {
								current.album = next.slice(0, maxFieldLen);
								changed = true;
							}
						}
					} else if (field === 'album_artist' && current.album_artist) {
						const text = current.album_artist;
						globalRe.lastIndex = 0;
						if (globalRe.test(text)) {
							globalRe.lastIndex = 0;
							const next = text
								.replace(globalRe, rule.replace_album_artist ?? '')
								.replace(/\\s+/g, ' ')
								.trim();
							if (next !== current.album_artist) {
								current.album_artist = next.slice(0, maxFieldLen);
								changed = true;
							}
						}
					}
				}
				if (changed) {
					ruleMatched = true;
				}
			}

			if (ruleMatched) {
				appliedRuleIds.push(rule.id);
				if (rule.stop_after_match) {
					break;
				}
			}
		}

		results[r] = { after: current, appliedRuleIds };
	}

	return results;
}

parentPort.on('message', (job) => {
	try {
		if (job.mode === 'batch') {
			const results = runBatchJob(job);
			parentPort.postMessage({ id: job.id, ok: true, results });
			return;
		}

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
let jobCount = 0;

export function getEditRuleWorkerStats(): {
	spawnCount: number;
	timeoutCount: number;
	jobCount: number;
	idleCount: number;
	activeCount: number;
} {
	return {
		spawnCount,
		timeoutCount,
		jobCount,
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
				resolve({
					status: 'ok',
					groups: msg.groups,
					updates: msg.updates,
					results: msg.results
				});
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
		jobCount += 1;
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
