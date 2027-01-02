import { eq, sql } from 'drizzle-orm';
import { db } from './db';
import { actors, localAccounts } from './db/schema';
import { INSTANCE_ACTOR_IDENTIFIER, getPublicOrigin } from './federation';
import { extractAuthToken, findAccountByScrobbleToken } from './scrobble';

export const CORS_HEADERS: Record<string, string> = {
	'Access-Control-Allow-Origin': '*',
	'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
	'Access-Control-Allow-Headers': 'Content-Type, Authorization'
};

export function corsPreflight(): Response {
	return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export function buildPublicReadCacheHeaders(
	isAuthenticated: boolean,
	publicMaxAgeSec = 60
): Record<string, string> {
	if (isAuthenticated) {
		return {
			...CORS_HEADERS,
			'Cache-Control': 'private, no-store',
			Vary: 'Authorization, Cookie'
		};
	}
	return {
		...CORS_HEADERS,
		'Cache-Control': `public, max-age=${publicMaxAgeSec}`,
		Vary: 'Authorization, Cookie'
	};
}

export async function resolveOptionalViewer(
	request: Request | undefined,
	url: URL,
	locals?: App.Locals
): Promise<{
	actor: typeof actors.$inferSelect;
	account: typeof localAccounts.$inferSelect;
} | null> {
	if (locals?.user) {
		return locals.user;
	}
	if (!request) return null;
	const token = extractAuthToken(request, url);
	if (!token) return null;
	return findAccountByScrobbleToken(token);
}

export function resolvePublicProfileWebUrl(
	actor: typeof actors.$inferSelect,
	username: string | null,
	origin: string
): string {
	if (username) {
		return `${origin}/users/${encodeURIComponent(username)}`;
	}
	if (actor.uri.startsWith('at://')) {
		const didOrHandle = actor.uri.slice('at://'.length).split('/')[0];
		return `https://bsky.app/profile/${encodeURIComponent(didOrHandle)}`;
	}
	if (/^https?:\/\//i.test(actor.uri)) {
		return actor.uri;
	}
	return origin;
}

export async function resolvePublicActor(rawHandle: string): Promise<{
	actor: typeof actors.$inferSelect;
	username: string | null;
} | null> {
	let decoded: string;
	try {
		decoded = decodeURIComponent(rawHandle);
	} catch {
		return null;
	}
	const cleaned = decoded.trim();
	if (!cleaned) return null;

	const withoutLeadingAt = cleaned.startsWith('@') ? cleaned.slice(1) : cleaned;
	const parts = withoutLeadingAt.split('@');
	const localHost = new URL(getPublicOrigin()).host.toLowerCase();

	if (parts[0].toLowerCase() === INSTANCE_ACTOR_IDENTIFIER) {
		return null;
	}

	if (parts.length === 1 || (parts.length === 2 && parts[1].toLowerCase() === localHost)) {
		const candidateUsername = parts[0].toLowerCase();
		const [localMatch] = await db
			.select({
				actor: actors,
				username: localAccounts.username
			})
			.from(localAccounts)
			.innerJoin(actors, eq(localAccounts.actorId, actors.id))
			.where(eq(localAccounts.username, candidateUsername))
			.limit(1);

		if (localMatch) {
			return localMatch;
		}
	}

	const canonicalLower = (cleaned.startsWith('@') ? cleaned : `@${cleaned}`).toLowerCase();
	const strippedLower = withoutLeadingAt.toLowerCase();
	const [actorRow] = await db
		.select()
		.from(actors)
		.where(
			sql`lower(${actors.handle}) = ${canonicalLower} OR lower(${actors.handle}) = ${strippedLower}`
		)
		.limit(1);

	if (!actorRow) return null;

	if (actorRow.isLocal) {
		const [acc] = await db
			.select({ username: localAccounts.username })
			.from(localAccounts)
			.where(eq(localAccounts.actorId, actorRow.id))
			.limit(1);
		return { actor: actorRow, username: acc?.username ?? null };
	}

	return { actor: actorRow, username: null };
}

function escapeXml(text: string): string {
	return (
		text
			// eslint-disable-next-line no-control-regex
			.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
			.replace(/&/g, '&amp;')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;')
			.replace(/"/g, '&quot;')
			.replace(/'/g, '&apos;')
	);
}

function truncateBadge(text: string, maxLen: number): string {
	return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text;
}

export function renderNowPlayingBadgeSvg(params: {
	playing: boolean;
	track?: string | null;
	artist?: string | null;
	handle: string;
}): string {
	const label = params.playing ? 'LISTENING' : 'LAST PLAYED';
	const mainText =
		params.track && params.artist
			? truncateBadge(`${params.artist} — ${params.track}`, 54)
			: truncateBadge(`${params.handle} · idle`, 54);

	const labelWidth = params.playing ? 86 : 94;
	const valueWidth = Math.max(150, Math.min(440, Math.round(mainText.length * 6.9) + 28));
	const totalWidth = labelWidth + valueWidth;
	const dotColor = params.playing ? '#2dd4bf' : '#71717a';
	const labelColor = params.playing ? '#2dd4bf' : '#a1a1aa';

	return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="32" viewBox="0 0 ${totalWidth} 32" role="img" aria-label="${escapeXml(`${label}: ${mainText}`)}">
  <title>${escapeXml(`${label}: ${mainText}`)}</title>
  <rect x="0.5" y="0.5" width="${totalWidth - 1}" height="31" rx="8" fill="#09090b" stroke="#27272a"/>
  <rect x="0.5" y="0.5" width="${labelWidth}" height="31" rx="8" fill="#18181b"/>
  <rect x="${labelWidth - 8}" y="1" width="8" height="30" fill="#18181b"/>
  <line x1="${labelWidth}" y1="1" x2="${labelWidth}" y2="31" stroke="#27272a"/>
  <circle cx="14" cy="16" r="3.5" fill="${dotColor}"/>
  <text x="24" y="20" fill="${labelColor}" font-family="Inter, system-ui, -apple-system, sans-serif" font-size="10" font-weight="700" letter-spacing="0.06em">${escapeXml(label)}</text>
  <text x="${labelWidth + 12}" y="20" fill="#f4f4f5" font-family="Inter, system-ui, -apple-system, sans-serif" font-size="12" font-weight="500">${escapeXml(mainText)}</text>
</svg>`;
}

export interface ListeningAtMatch {
	matched: boolean;
	live: boolean;
	ts: string;
	track: string | null;
	artist: string | null;
	album: string | null;
	cover_url: string | null;
	listened_at: string | null;
	delta_seconds: number | null;
	listen_url?: string | null;
}

export function parseQueryTimestamp(raw: string): Date | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;
	if (/^\d{9,13}$/.test(trimmed)) {
		const num = Number(trimmed);
		const ms = trimmed.length <= 10 ? num * 1000 : num;
		const d = new Date(ms);
		return Number.isNaN(d.getTime()) ? null : d;
	}
	const d = new Date(trimmed);
	return Number.isNaN(d.getTime()) ? null : d;
}
