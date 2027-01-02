import { eq } from 'drizzle-orm';
import { db } from './db';
import { actors, localAccounts } from './db/schema';
import { runAtProtoInboundSyncPass } from './atproto';
import { generateAlbumCollage, type CollageGridSize } from './collage';
import { publishCollageToFediverse, type MastodonCrossPostMode } from './federation';
import { runArtworkBackfillPass } from './metadata';
import { invalidateNeighborCache } from './reports';
import { runStreamingPollPass } from './streaming';

export interface WeeklyDigestPrefs {
	enabled: boolean;
	size: CollageGridSize;
	showLabels: boolean;
	postToMastodon: boolean;
	mastodonMode: MastodonCrossPostMode;
	dayOfWeekUtc: number; // 0 = Sunday .. 6 = Saturday
	hourUtc: number; // 0..23
	lastDigestIsoWeek?: string | null;
}

export interface AccountPrefs {
	weeklyDigest: WeeklyDigestPrefs;
	hideFromNeighbors: boolean;
	applyEditRulesOnImport: boolean;
}

export const DEFAULT_WEEKLY_DIGEST_PREFS: WeeklyDigestPrefs = {
	enabled: false,
	size: 3,
	showLabels: true,
	postToMastodon: false,
	mastodonMode: 'native',
	dayOfWeekUtc: 0, // Sunday
	hourUtc: 18,
	lastDigestIsoWeek: null
};

export function parseAccountPrefs(prefsJson: string | null | undefined): AccountPrefs {
	let raw: Partial<AccountPrefs> = {};
	if (prefsJson) {
		try {
			raw = JSON.parse(prefsJson) as Partial<AccountPrefs>;
		} catch {
			raw = {};
		}
	}
	const wd = raw.weeklyDigest;
	const size: CollageGridSize = wd?.size === 4 || wd?.size === 5 ? wd.size : 3;
	const day =
		typeof wd?.dayOfWeekUtc === 'number' && wd.dayOfWeekUtc >= 0 && wd.dayOfWeekUtc <= 6
			? Math.floor(wd.dayOfWeekUtc)
			: DEFAULT_WEEKLY_DIGEST_PREFS.dayOfWeekUtc;
	const hour =
		typeof wd?.hourUtc === 'number' && wd.hourUtc >= 0 && wd.hourUtc <= 23
			? Math.floor(wd.hourUtc)
			: DEFAULT_WEEKLY_DIGEST_PREFS.hourUtc;

	return {
		weeklyDigest: {
			enabled: Boolean(wd?.enabled),
			size,
			showLabels: wd?.showLabels ?? true,
			postToMastodon: Boolean(wd?.postToMastodon),
			mastodonMode: wd?.mastodonMode === 'boost' ? 'boost' : 'native',
			dayOfWeekUtc: day,
			hourUtc: hour,
			lastDigestIsoWeek: wd?.lastDigestIsoWeek ?? null
		},
		hideFromNeighbors: Boolean(raw.hideFromNeighbors),
		applyEditRulesOnImport: Boolean(raw.applyEditRulesOnImport)
	};
}

export function updateAccountPrefs(
	actorId: string,
	patch: {
		hideFromNeighbors?: boolean;
		applyEditRulesOnImport?: boolean;
	}
): AccountPrefs {
	return db.transaction(
		(tx) => {
			const account = tx
				.select({ prefsJson: localAccounts.prefsJson })
				.from(localAccounts)
				.where(eq(localAccounts.actorId, actorId))
				.limit(1)
				.get();

			let rawObj: Record<string, unknown> = {};
			if (account?.prefsJson) {
				try {
					const parsed = JSON.parse(account.prefsJson) as unknown;
					if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
						rawObj = parsed as Record<string, unknown>;
					}
				} catch {
					rawObj = {};
				}
			}

			const current = parseAccountPrefs(account?.prefsJson);
			const next: AccountPrefs = {
				...current,
				...(typeof patch.hideFromNeighbors === 'boolean'
					? { hideFromNeighbors: patch.hideFromNeighbors }
					: {}),
				...(typeof patch.applyEditRulesOnImport === 'boolean'
					? { applyEditRulesOnImport: patch.applyEditRulesOnImport }
					: {})
			};

			tx.update(localAccounts)
				.set({
					prefsJson: JSON.stringify({
						...rawObj,
						weeklyDigest: next.weeklyDigest,
						hideFromNeighbors: next.hideFromNeighbors,
						applyEditRulesOnImport: next.applyEditRulesOnImport
					})
				})
				.where(eq(localAccounts.actorId, actorId))
				.run();

			if (next.hideFromNeighbors !== current.hideFromNeighbors) {
				invalidateNeighborCache();
			}

			return next;
		},
		{ behavior: 'immediate' }
	);
}

export function getIsoWeekKey(date: Date): string {
	const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
	const dayNum = d.getUTCDay() || 7;
	d.setUTCDate(d.getUTCDate() + 4 - dayNum);
	const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
	const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
	return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export function updateWeeklyDigestPrefs(
	actorId: string,
	patch: Partial<WeeklyDigestPrefs>
): Promise<WeeklyDigestPrefs> {
	const next = db.transaction(
		(tx) => {
			const account = tx
				.select({ prefsJson: localAccounts.prefsJson })
				.from(localAccounts)
				.where(eq(localAccounts.actorId, actorId))
				.limit(1)
				.get();

			let rawObj: Record<string, unknown> = {};
			if (account?.prefsJson) {
				try {
					const parsed = JSON.parse(account.prefsJson) as unknown;
					if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
						rawObj = parsed as Record<string, unknown>;
					}
				} catch {
					rawObj = {};
				}
			}

			const current = parseAccountPrefs(account?.prefsJson);
			const updated: WeeklyDigestPrefs = {
				...current.weeklyDigest,
				...patch,
				size:
					patch.size === 4 || patch.size === 5
						? patch.size
						: patch.size === 3
							? 3
							: current.weeklyDigest.size
			};

			const updatedPrefs = {
				...rawObj,
				weeklyDigest: updated
			};

			tx.update(localAccounts)
				.set({ prefsJson: JSON.stringify(updatedPrefs) })
				.where(eq(localAccounts.actorId, actorId))
				.run();

			return updated;
		},
		{ behavior: 'immediate' }
	);

	return Promise.resolve(next);
}

export interface DigestPassSummary {
	checked: number;
	published: number;
	skipped: number;
	errors: number;
}

let digestPassInFlight: Promise<DigestPassSummary> | null = null;
let atprotoSyncInFlight = false;
let streamingPollInFlight = false;

export async function runWeeklyDigestPass(options?: {
	now?: Date;
	force?: boolean;
}): Promise<DigestPassSummary> {
	if (digestPassInFlight) return digestPassInFlight;
	digestPassInFlight = executeWeeklyDigestPass(options).finally(() => {
		digestPassInFlight = null;
	});
	return digestPassInFlight;
}

function getScheduledDigestTimestampForIsoWeek(
	now: Date,
	dayOfWeekUtc: number,
	hourUtc: number
): Date {
	// ISO week starts Monday (offset 0) through Sunday (offset 6)
	const utcDay = now.getUTCDay(); // 0=Sun..6=Sat
	const daysSinceMonday = (utcDay + 6) % 7;
	const mondayMs = Date.UTC(
		now.getUTCFullYear(),
		now.getUTCMonth(),
		now.getUTCDate() - daysSinceMonday,
		0,
		0,
		0
	);
	const targetOffsetFromMonday = (dayOfWeekUtc + 6) % 7;
	return new Date(mondayMs + targetOffsetFromMonday * 86_400_000 + hourUtc * 3_600_000);
}

async function executeWeeklyDigestPass(options?: {
	now?: Date;
	force?: boolean;
}): Promise<DigestPassSummary> {
	const now = options?.now ?? new Date();
	const force = Boolean(options?.force);
	const currentWeek = getIsoWeekKey(now);

	const rows = await db
		.select({
			account: localAccounts,
			actor: actors
		})
		.from(localAccounts)
		.innerJoin(actors, eq(localAccounts.actorId, actors.id));

	const summary: DigestPassSummary = { checked: rows.length, published: 0, skipped: 0, errors: 0 };

	for (const { account, actor } of rows) {
		if (actor.movedToUri) {
			summary.skipped += 1;
			continue;
		}
		const prefs = parseAccountPrefs(account.prefsJson);
		const wd = prefs.weeklyDigest;

		if (!wd.enabled) {
			summary.skipped += 1;
			continue;
		}

		if (!force) {
			if (wd.lastDigestIsoWeek === currentWeek) {
				summary.skipped += 1;
				continue;
			}
			const scheduledAt = getScheduledDigestTimestampForIsoWeek(now, wd.dayOfWeekUtc, wd.hourUtc);
			if (now.getTime() < scheduledAt.getTime()) {
				summary.skipped += 1;
				continue;
			}
		}

		try {
			const collage = await generateAlbumCollage({
				actorId: account.actorId,
				size: wd.size,
				period: '7d',
				showLabels: wd.showLabels,
				publicOnly: true
			});

			if (collage.albums.length === 0) {
				summary.skipped += 1;
				continue;
			}

			await publishCollageToFediverse({
				actorId: account.actorId,
				username: account.username,
				instanceDomain: account.instanceDomain,
				accessToken: account.accessToken,
				size: wd.size,
				period: '7d',
				png: collage.png,
				altText: collage.altText,
				postToMastodon: wd.postToMastodon,
				mastodonMode: wd.mastodonMode
			});

			await updateWeeklyDigestPrefs(account.actorId, {
				lastDigestIsoWeek: currentWeek
			});
			summary.published += 1;
		} catch (err) {
			console.error(`[scheduler] Weekly digest failed for ${account.username}:`, err);
			summary.errors += 1;
		}
	}

	return summary;
}

const SCHEDULER_GLOBAL_KEY = '__fediscrobbleSchedulerTimer' as const;
const ARTWORK_BACKFILL_INTERVAL_KEY = '__fediscrobbleArtworkBackfillTimer' as const;
const ARTWORK_BACKFILL_STARTUP_KEY = '__fediscrobbleArtworkBackfillStartup' as const;
const STREAMING_POLL_INTERVAL_KEY = '__fediscrobbleStreamingPollTimer' as const;
const ARTWORK_BACKFILL_INTERVAL_MS = 5 * 60 * 1000;
const ARTWORK_BACKFILL_STARTUP_DELAY_MS = 10 * 1000;
const STREAMING_POLL_INTERVAL_MS = 60 * 1000;

type GlobalWithScheduler = typeof globalThis & {
	[SCHEDULER_GLOBAL_KEY]?: ReturnType<typeof setInterval>;
	[ARTWORK_BACKFILL_INTERVAL_KEY]?: ReturnType<typeof setInterval>;
	[ARTWORK_BACKFILL_STARTUP_KEY]?: ReturnType<typeof setTimeout>;
	[STREAMING_POLL_INTERVAL_KEY]?: ReturnType<typeof setInterval>;
};

export function startWeeklyDigestScheduler() {
	const g = globalThis as GlobalWithScheduler;
	if (
		process.env.NODE_ENV === 'test' ||
		process.env.VITEST === 'true' ||
		process.env.FEDISCROBBLE_DISABLE_SCHEDULER === '1'
	) {
		return;
	}

	if (!g[SCHEDULER_GLOBAL_KEY]) {
		// Check every 30 minutes whether any opt-in users are due for their weekly digest or ATProto sync
		const timer = setInterval(
			() => {
				void runWeeklyDigestPass().catch((err) => {
					console.error('[scheduler] Weekly digest pass error:', err);
				});
				if (!atprotoSyncInFlight) {
					atprotoSyncInFlight = true;
					void runAtProtoInboundSyncPass()
						.catch((err) => {
							console.error('[scheduler] ATProto inbound sync error:', err);
						})
						.finally(() => {
							atprotoSyncInFlight = false;
						});
				}
			},
			30 * 60 * 1000
		);
		timer.unref();
		g[SCHEDULER_GLOBAL_KEY] = timer;
	}

	if (process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH !== '1' && !g[ARTWORK_BACKFILL_INTERVAL_KEY]) {
		const triggerArtworkBackfill = () => {
			void runArtworkBackfillPass({ limit: 12 }).catch((err) => {
				console.error('[scheduler] Artwork backfill pass error:', err);
			});
		};

		const startupTimer = setTimeout(() => {
			delete g[ARTWORK_BACKFILL_STARTUP_KEY];
			triggerArtworkBackfill();
		}, ARTWORK_BACKFILL_STARTUP_DELAY_MS);
		startupTimer.unref();
		g[ARTWORK_BACKFILL_STARTUP_KEY] = startupTimer;

		const artworkTimer = setInterval(triggerArtworkBackfill, ARTWORK_BACKFILL_INTERVAL_MS);
		artworkTimer.unref();
		g[ARTWORK_BACKFILL_INTERVAL_KEY] = artworkTimer;
	}

	if (!g[STREAMING_POLL_INTERVAL_KEY]) {
		const streamingTimer = setInterval(() => {
			if (streamingPollInFlight) return;
			streamingPollInFlight = true;
			void runStreamingPollPass()
				.catch((err) => {
					console.error('[scheduler] Streaming poll pass error:', err);
				})
				.finally(() => {
					streamingPollInFlight = false;
				});
		}, STREAMING_POLL_INTERVAL_MS);
		streamingTimer.unref();
		g[STREAMING_POLL_INTERVAL_KEY] = streamingTimer;
	}
}

export function stopWeeklyDigestScheduler(): void {
	const g = globalThis as GlobalWithScheduler;
	const timer = g[SCHEDULER_GLOBAL_KEY];
	if (timer) {
		clearInterval(timer);
		delete g[SCHEDULER_GLOBAL_KEY];
	}
	const startupTimer = g[ARTWORK_BACKFILL_STARTUP_KEY];
	if (startupTimer) {
		clearTimeout(startupTimer);
		delete g[ARTWORK_BACKFILL_STARTUP_KEY];
	}
	const artworkTimer = g[ARTWORK_BACKFILL_INTERVAL_KEY];
	if (artworkTimer) {
		clearInterval(artworkTimer);
		delete g[ARTWORK_BACKFILL_INTERVAL_KEY];
	}
	const streamingTimer = g[STREAMING_POLL_INTERVAL_KEY];
	if (streamingTimer) {
		clearInterval(streamingTimer);
		delete g[STREAMING_POLL_INTERVAL_KEY];
	}
}
