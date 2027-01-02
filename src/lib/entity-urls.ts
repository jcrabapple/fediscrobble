import type { StatsPeriod } from '#lib/stats-period';

export type EntityScope = 'global' | 'mine';

export function artistHref(artistName: string): string {
	return `/artist/${encodeURIComponent(artistName)}`;
}

export function albumHref(artistName: string, albumName: string): string {
	return `/album/${encodeURIComponent(artistName)}/${encodeURIComponent(albumName)}`;
}

export function trackHref(artistName: string, trackName: string): string {
	return `/track/${encodeURIComponent(artistName)}/${encodeURIComponent(trackName)}`;
}

export function tagHref(tag: string): string {
	const trimmed = tag.trim();
	const slug = trimmed
		.toLowerCase()
		.replace(/[\s_-]+/g, '-')
		.replace(/^-+|-+$/g, '');
	return `/tag/${encodeURIComponent(slug || trimmed)}`;
}

export function buildEntityViewHref(
	canonicalPath: string,
	period: StatsPeriod,
	scope: EntityScope,
	options?: { explicitGlobal?: boolean }
): string {
	const params = new URLSearchParams();
	params.set('period', period);
	if (scope === 'mine' || options?.explicitGlobal) {
		params.set('scope', scope);
	}
	return `${canonicalPath}?${params.toString()}`;
}

export function viewerLibraryEntityHref(params: {
	username?: string | null;
	entityType: 'artist' | 'album' | 'track';
	artist?: string | null;
	releaseId?: string | null;
	normalizedTrackKey?: string | null;
}): string | null {
	const username = params.username?.trim();
	if (!username) return null;
	const base = `/users/${encodeURIComponent(username)}`;
	const artist = params.artist?.trim() || null;

	if (params.entityType === 'artist') {
		return artist ? `${base}?artist=${encodeURIComponent(artist)}` : null;
	}
	if (params.entityType === 'album') {
		const releaseId = params.releaseId?.trim() || null;
		if (releaseId) {
			return `${base}?release=${encodeURIComponent(releaseId)}`;
		}
		return artist ? `${base}?artist=${encodeURIComponent(artist)}` : null;
	}
	const trackKey = params.normalizedTrackKey?.trim() || null;
	if (trackKey) {
		return `${base}?track=${encodeURIComponent(trackKey)}`;
	}
	return artist ? `${base}?artist=${encodeURIComponent(artist)}` : null;
}

export function extractLocalUsernameFromUri(
	uri: string | null | undefined,
	isLocal?: boolean
): string | null {
	if (!uri) return null;
	if (isLocal === false) return null;
	const match = uri.match(/\/users\/([^/?#]+)$/);
	return match?.[1] ? decodeURIComponent(match[1]) : null;
}

export function extractAtProtoRkey(atprotoUri: string | null | undefined): {
	did: string;
	rkey: string;
} | null {
	if (!atprotoUri || !atprotoUri.startsWith('at://')) return null;
	const parts = atprotoUri.slice('at://'.length).split('/');
	if (parts.length >= 3 && parts[0] && parts[2]) {
		return { did: parts[0], rkey: parts[2] };
	}
	return null;
}

export function listenPermalinkHref(params: {
	id: string;
	username?: string | null;
	actorHandle?: string | null;
	actorUri?: string | null;
	isLocal?: boolean;
	atprotoUri?: string | null;
	useShortPrefix?: boolean;
}): string {
	const localUsername =
		params.username?.trim() || extractLocalUsernameFromUri(params.actorUri, params.isLocal);
	if (localUsername) {
		const prefix = params.useShortPrefix ? '/@' : '/users/';
		return `${prefix}${encodeURIComponent(localUsername)}/listens/${encodeURIComponent(params.id)}`;
	}

	const atParts = extractAtProtoRkey(params.atprotoUri);
	if (atParts) {
		return `/listen/${encodeURIComponent(atParts.did)}/${encodeURIComponent(atParts.rkey)}`;
	}

	const didFromUri = params.actorUri?.startsWith('at://')
		? params.actorUri.slice('at://'.length).split('/')[0]
		: null;
	const actorSlug = didFromUri || params.actorHandle?.trim() || 'unknown';
	return `/listen/${encodeURIComponent(actorSlug)}/${encodeURIComponent(params.id)}`;
}

export function formatUtcTimestamp(dateVal: Date | string): string {
	const date = typeof dateVal === 'string' ? new Date(dateVal) : dateVal;
	return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

export function formatRelativeTime(dateVal: Date | string, nowMs = Date.now()): string {
	const date = typeof dateVal === 'string' ? new Date(dateVal) : dateVal;
	const ts = date.getTime();
	if (Number.isNaN(ts)) return '';
	const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
	if (diffSec < 60) return 'just now';
	if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
	if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
	if (diffSec < 30 * 86400) return `${Math.floor(diffSec / 86400)}d ago`;
	return date.toLocaleDateString(undefined, {
		year: 'numeric',
		month: 'short',
		day: 'numeric'
	});
}
