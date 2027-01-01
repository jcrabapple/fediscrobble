export const OBSESSION_REASON_MAX_LENGTH = 200;

export type ObsessionVisibility = 'public' | 'unlisted' | 'followers';

export interface ObsessionTrackInput {
	artist: string;
	track: string;
	album?: string | null;
	recordingMbid?: string | null;
	coverUrl?: string | null;
}

export interface ObsessionView {
	id: string;
	track: string;
	artist: string;
	album: string;
	normalized_track_key: string;
	recording_mbid: string | null;
	reason: string;
	visibility: ObsessionVisibility;
	started_at: string;
	expires_at: string;
	ended_at: string | null;
	active: boolean;
	cover_url?: string | null;
}

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export function formatObsessionRemaining(expiresAt: string, nowMs = Date.now()): string {
	const expiryMs = new Date(expiresAt).getTime();
	if (Number.isNaN(expiryMs)) return '';
	const diffMs = expiryMs - nowMs;
	if (diffMs <= 0) return 'Expired';
	if (diffMs < HOUR_MS) {
		const mins = Math.max(1, Math.ceil(diffMs / MINUTE_MS));
		return `${mins} ${mins === 1 ? 'min' : 'mins'} left`;
	}
	if (diffMs < DAY_MS) {
		const hours = Math.max(1, Math.ceil(diffMs / HOUR_MS));
		return `${hours} ${hours === 1 ? 'hour' : 'hours'} left`;
	}
	const days = Math.max(1, Math.ceil(diffMs / DAY_MS));
	return `${days} ${days === 1 ? 'day' : 'days'} left`;
}

export function formatObsessionVisibility(visibility: string): string {
	if (visibility === 'followers') return 'Followers only';
	if (visibility === 'unlisted') return 'Unlisted';
	return 'Public';
}

export function formatObsessionDateRange(
	startedAt: string,
	expiresAt: string,
	endedAt: string | null,
	nowMs = Date.now()
): { dateRange: string; durationLabel: string; endedEarly: boolean } {
	const start = new Date(startedAt);
	const expires = new Date(expiresAt);
	const ended = endedAt ? new Date(endedAt) : null;
	const effectiveEnd =
		ended &&
		!Number.isNaN(ended.getTime()) &&
		(Number.isNaN(expires.getTime()) || ended.getTime() < expires.getTime())
			? ended
			: expires;

	const currentYear = new Date(nowMs).getUTCFullYear();
	const includeYear =
		start.getUTCFullYear() !== currentYear ||
		effectiveEnd.getUTCFullYear() !== currentYear ||
		start.getUTCFullYear() !== effectiveEnd.getUTCFullYear();

	const fmtOptions: Intl.DateTimeFormatOptions = includeYear
		? { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }
		: { month: 'short', day: 'numeric', timeZone: 'UTC' };

	const startLabel = Number.isNaN(start.getTime())
		? startedAt
		: start.toLocaleDateString('en-US', fmtOptions);
	const endLabel = Number.isNaN(effectiveEnd.getTime())
		? (endedAt ?? expiresAt)
		: effectiveEnd.toLocaleDateString('en-US', fmtOptions);

	const rawElapsedMs = effectiveEnd.getTime() - start.getTime();
	const elapsedMs = Number.isFinite(rawElapsedMs) ? Math.max(0, rawElapsedMs) : 0;
	const days = Math.max(1, Math.round(elapsedMs / DAY_MS));
	const durationLabel = `${days} ${days === 1 ? 'day' : 'days'}`;

	const endedEarly =
		ended !== null &&
		!Number.isNaN(ended.getTime()) &&
		!Number.isNaN(expires.getTime()) &&
		ended.getTime() < expires.getTime() - MINUTE_MS;

	return {
		dateRange: `${startLabel} – ${endLabel}`,
		durationLabel,
		endedEarly
	};
}

function normalizeComparable(value: string): string {
	return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function isSameObsessionTrack(
	a: { artist: string; track: string } | null | undefined,
	b: { artist: string; track: string } | null | undefined
): boolean {
	if (!a || !b) return false;
	return (
		normalizeComparable(a.artist) === normalizeComparable(b.artist) &&
		normalizeComparable(a.track) === normalizeComparable(b.track)
	);
}

export function isFeaturedMirrorOfObsession(
	featured: { type: string; title: string; subtitle?: string } | null | undefined,
	obsession: { track: string; artist: string; reason?: string } | null | undefined
): boolean {
	if (!featured || !obsession) return false;
	if (featured.type === 'obsession') return true;
	if (featured.type !== 'track') return false;
	if (featured.title !== obsession.track) return false;
	const expectedWithReason = obsession.reason
		? `${obsession.artist} — ${obsession.reason}`
		: obsession.artist;
	return featured.subtitle === obsession.artist || featured.subtitle === expectedWithReason;
}
