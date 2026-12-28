import { and, asc, desc, eq, gte, inArray, isNotNull, lte, ne, or, sql } from 'drizzle-orm';
import { db } from './db';
import {
	actors,
	entityMetadata,
	localAccounts,
	mirrors,
	releases,
	scrobbles,
	trackFeedback
} from './db/schema';
import { INSTANCE_ACTOR_IDENTIFIER, getPublicOrigin } from './federation';
import {
	ARTWORK_USER_AGENT,
	normalizeAlbumKey,
	normalizeArtworkUrl,
	normalizeKeyPart,
	normalizeTrackKey,
	queueMissingArtworkLookups,
	waitMusicBrainzRateLimit
} from './metadata';
import { resolvePublicActor } from './public-api';
import { escapeLikePattern, type ScrobbleVisibility } from './scrobble';
import {
	getLeaderboardPeriodSince,
	isAcceptedFollower,
	parseLeaderboardPeriod,
	type LeaderboardPeriod
} from './social';
import { assertPublicHttpUrl, readBoundedJson, safePublicFetch } from './url';
import { buildEntityTagKey, getEntityPersonalTags, searchTags, type TagEntityType } from './tags';
import {
	albumHref,
	artistHref,
	extractAtProtoRkey,
	extractLocalUsernameFromUri,
	listenPermalinkHref,
	trackHref
} from '#lib/entity-urls';
import { getStatsPeriodSince, STATS_PERIODS, type StatsPeriod } from '#lib/stats-period';

const VISIBLE_ENTITY_SCOPES: ScrobbleVisibility[] = ['public', 'unlisted'];
const ENTITY_META_HIT_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const ENTITY_META_MISS_TTL_MS = 3 * 24 * 60 * 60 * 1000;
const ENTITY_META_TIMEOUT_MS = 2500;
const MAX_PENDING_ENTITY_METADATA_LOOKUPS = 150;

const VALID_ENTITY_PERIODS = new Set<string>(STATS_PERIODS.map((p) => p.value));

export function parseEntityPeriod(raw: string | null | undefined): StatsPeriod {
	if (raw && VALID_ENTITY_PERIODS.has(raw)) {
		return raw as StatsPeriod;
	}
	return 'all';
}

export function safeDecodeParam(raw: string): string {
	try {
		return decodeURIComponent(raw).trim();
	} catch {
		return raw.trim();
	}
}

export function stripHtmlTags(raw: string, maxLen = 1200): string {
	let prev = raw;
	let next = prev
		.replace(/<\/?(?:p|div|br|li|h[1-6]|blockquote|tr)[^>]*>/gi, ' ')
		.replace(/<[^>]*>/g, '');
	while (next !== prev) {
		prev = next;
		next = prev
			.replace(/<\/?(?:p|div|br|li|h[1-6]|blockquote|tr)[^>]*>/gi, ' ')
			.replace(/<[^>]*>/g, '');
	}
	const cleaned = next.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim();
	if (cleaned.length <= maxLen) return cleaned;
	const sliced = cleaned.slice(0, maxLen - 1).trimEnd();
	return `${sliced}…`;
}

export function sanitizeHttpsUrl(raw: string | null | undefined): string | null {
	if (!raw || typeof raw !== 'string') return null;
	try {
		const parsed = assertPublicHttpUrl(raw, 'external URL');
		if (parsed.protocol !== 'https:') return null;
		return parsed.href;
	} catch {
		return null;
	}
}

interface ResolvedEntityMeta {
	mbid: string | null;
	summary: string | null;
	summarySource: 'wikipedia' | 'musicbrainz' | null;
	summaryUrl: string | null;
	imageUrl: string | null;
	externalUrls: Record<string, string>;
	mbTags: string[];
}

interface MusicBrainzUrlRelation {
	type?: string;
	url?: { resource?: string };
}

interface MusicBrainzTagItem {
	name?: string;
	count?: number;
}

function parseExternalUrls(rawJson: string | null | undefined): Record<string, string> {
	if (!rawJson) return {};
	try {
		const parsed = JSON.parse(rawJson) as unknown;
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
		const out: Record<string, string> = {};
		for (const [k, v] of Object.entries(parsed)) {
			if (typeof v === 'string') {
				const safe = sanitizeHttpsUrl(v);
				if (safe) out[k] = safe;
			}
		}
		return out;
	} catch {
		return {};
	}
}

function parseMbTags(rawJson: string | null | undefined): string[] {
	if (!rawJson) return [];
	try {
		const parsed = JSON.parse(rawJson) as unknown;
		if (!Array.isArray(parsed)) return [];
		return parsed.filter((t): t is string => typeof t === 'string' && t.trim().length > 0);
	} catch {
		return [];
	}
}

function extractEnWikipediaTitle(relations: MusicBrainzUrlRelation[]): {
	title: string;
	wikiUrl: string;
} | null {
	for (const rel of relations) {
		const resource = rel.url?.resource;
		if (!resource) continue;
		const safe = sanitizeHttpsUrl(resource);
		if (!safe) continue;
		try {
			const parsed = new URL(safe);
			if (parsed.hostname === 'en.wikipedia.org' && parsed.pathname.startsWith('/wiki/')) {
				const title = decodeURIComponent(parsed.pathname.slice('/wiki/'.length)).trim();
				if (title) {
					return { title, wikiUrl: parsed.href };
				}
			}
		} catch {
			// Ignore malformed URL
		}
	}
	return null;
}

function extractExternalUrlsFromRelations(
	relations: MusicBrainzUrlRelation[]
): Record<string, string> {
	const urls: Record<string, string> = {};
	for (const rel of relations) {
		const safe = sanitizeHttpsUrl(rel.url?.resource);
		if (!safe) continue;
		const type = (rel.type || 'link').toLowerCase().replace(/\s+/g, '_');
		if (!urls[type]) {
			urls[type] = safe;
		}
	}
	return urls;
}

function extractTopTags(tags: MusicBrainzTagItem[] | undefined): string[] {
	if (!Array.isArray(tags)) return [];
	return [...tags]
		.filter((t) => typeof t.name === 'string' && t.name.trim().length > 0)
		.sort((a, b) => (b.count ?? 0) - (a.count ?? 0))
		.slice(0, 8)
		.map((t) => t.name!.trim());
}

async function fetchWikipediaSummary(
	title: string,
	signal: AbortSignal
): Promise<{
	summary: string | null;
	summaryUrl: string | null;
	imageUrl: string | null;
	transientError: boolean;
}> {
	const apiUrl = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`;
	const res = await safePublicFetch(apiUrl, {
		headers: {
			'User-Agent': ARTWORK_USER_AGENT,
			Accept: 'application/json'
		},
		signal
	});
	if (res.status === 429 || res.status >= 500) {
		return { summary: null, summaryUrl: null, imageUrl: null, transientError: true };
	}
	if (!res.ok) {
		return { summary: null, summaryUrl: null, imageUrl: null, transientError: false };
	}
	const data = await readBoundedJson<{
		type?: string;
		extract?: string;
		content_urls?: { desktop?: { page?: string } };
		thumbnail?: { source?: string };
		originalimage?: { source?: string };
	}>(res, 256_000);

	if (data.type === 'disambiguation') {
		return { summary: null, summaryUrl: null, imageUrl: null, transientError: false };
	}

	const summary = data.extract ? stripHtmlTags(data.extract, 1200) : null;
	const summaryUrl = sanitizeHttpsUrl(data.content_urls?.desktop?.page);
	const imageUrl = normalizeArtworkUrl(
		data.originalimage?.source ?? data.thumbnail?.source ?? null
	);

	return {
		summary: summary && summary.length > 0 ? summary : null,
		summaryUrl,
		imageUrl,
		transientError: false
	};
}

interface EntityMetadataLookupParams {
	entityType: 'artist' | 'album' | 'track';
	normalizedKey: string;
	displayName: string;
	secondaryName?: string;
	mbid?: string | null;
}

interface UpstreamEntityMetaResult {
	meta: ResolvedEntityMeta;
	transientError: boolean;
}

function createEmptyEntityMeta(mbid?: string | null): ResolvedEntityMeta {
	return {
		mbid: mbid?.trim() || null,
		summary: null,
		summarySource: null,
		summaryUrl: null,
		imageUrl: null,
		externalUrls: {},
		mbTags: []
	};
}

function mapEntityMetadataRow(row: typeof entityMetadata.$inferSelect): ResolvedEntityMeta {
	return {
		mbid: row.mbid,
		summary: row.summary ? stripHtmlTags(row.summary, 1200) : null,
		summarySource:
			row.summarySource === 'wikipedia' || row.summarySource === 'musicbrainz'
				? row.summarySource
				: null,
		summaryUrl: sanitizeHttpsUrl(row.summaryUrl),
		imageUrl: normalizeArtworkUrl(row.imageUrl),
		externalUrls: parseExternalUrls(row.externalUrlsJson),
		mbTags: parseMbTags(row.mbTagsJson)
	};
}

async function fetchEntityMetadataFromUpstream(params: {
	entityType: 'artist' | 'album' | 'track';
	displayName: string;
	secondaryName?: string;
	mbid?: string | null;
}): Promise<UpstreamEntityMetaResult> {
	const controller = new AbortController();
	let resolveTimeout!: (result: UpstreamEntityMetaResult) => void;

	const timeoutPromise = new Promise<UpstreamEntityMetaResult>((resolve) => {
		resolveTimeout = resolve;
	});

	const timer = setTimeout(() => {
		controller.abort();
		resolveTimeout({
			meta: createEmptyEntityMeta(params.mbid),
			transientError: true
		});
	}, ENTITY_META_TIMEOUT_MS);

	try {
		const run = async (): Promise<UpstreamEntityMetaResult> => {
			let resolvedMbid = params.mbid?.trim() || null;
			let relations: MusicBrainzUrlRelation[] = [];
			let mbTags: string[] = [];
			let transientError = false;

			if (!resolvedMbid && params.entityType === 'artist') {
				await waitMusicBrainzRateLimit(controller.signal);
				if (controller.signal.aborted) {
					return { meta: createEmptyEntityMeta(params.mbid), transientError: true };
				}
				const escaped = params.displayName.replace(/\\/g, '\\\\').replace(/"/g, '\\"').trim();
				const searchUrl = `https://musicbrainz.org/ws/2/artist/?query=${encodeURIComponent(`artist:"${escaped}"`)}&fmt=json&limit=3`;
				const searchRes = await safePublicFetch(searchUrl, {
					headers: { 'User-Agent': ARTWORK_USER_AGENT, Accept: 'application/json' },
					signal: controller.signal
				});
				if (searchRes.status === 429 || searchRes.status >= 500) {
					return { meta: createEmptyEntityMeta(params.mbid), transientError: true };
				}
				if (searchRes.ok) {
					const payload = await readBoundedJson<{
						artists?: Array<{
							id?: string;
							name?: string;
							score?: number;
							tags?: MusicBrainzTagItem[];
						}>;
					}>(searchRes, 512_000);
					const targetNorm = normalizeKeyPart(params.displayName);
					const matched =
						payload.artists?.find((a) => a.name && normalizeKeyPart(a.name) === targetNorm) ??
						payload.artists?.find((a) => (a.score ?? 0) >= 95);
					if (matched?.id) {
						resolvedMbid = matched.id;
						mbTags = extractTopTags(matched.tags);
					}
				}
			}

			if (resolvedMbid) {
				await waitMusicBrainzRateLimit(controller.signal);
				if (controller.signal.aborted) {
					return { meta: createEmptyEntityMeta(params.mbid), transientError: true };
				}
				const mbEndpoint =
					params.entityType === 'artist'
						? 'artist'
						: params.entityType === 'album'
							? 'release-group'
							: 'recording';
				const detailUrl = `https://musicbrainz.org/ws/2/${mbEndpoint}/${encodeURIComponent(resolvedMbid)}?inc=url-rels+tags&fmt=json`;
				const detailRes = await safePublicFetch(detailUrl, {
					headers: { 'User-Agent': ARTWORK_USER_AGENT, Accept: 'application/json' },
					signal: controller.signal
				});
				if (detailRes.status === 429 || detailRes.status >= 500) {
					transientError = true;
				} else if (detailRes.ok) {
					const detail = await readBoundedJson<{
						relations?: MusicBrainzUrlRelation[];
						tags?: MusicBrainzTagItem[];
					}>(detailRes, 512_000);
					if (Array.isArray(detail.relations)) {
						relations = detail.relations;
					}
					const extractedTags = extractTopTags(detail.tags);
					if (extractedTags.length > 0) {
						mbTags = extractedTags;
					}
				}
			}

			const externalUrls = extractExternalUrlsFromRelations(relations);
			const wikiMatch = extractEnWikipediaTitle(relations);
			let summary: string | null = null;
			let summarySource: 'wikipedia' | 'musicbrainz' | null = null;
			let summaryUrl: string | null = null;
			let imageUrl: string | null = null;

			if (wikiMatch && !transientError) {
				if (controller.signal.aborted) {
					return { meta: createEmptyEntityMeta(params.mbid), transientError: true };
				}
				const wiki = await fetchWikipediaSummary(wikiMatch.title, controller.signal);
				if (wiki.transientError) {
					transientError = true;
				} else {
					summary = wiki.summary;
					summaryUrl = wiki.summaryUrl ?? wikiMatch.wikiUrl;
					imageUrl = wiki.imageUrl;
					if (summary) {
						summarySource = 'wikipedia';
					}
				}
			}

			if (controller.signal.aborted) {
				transientError = true;
			}

			return {
				meta: {
					mbid: resolvedMbid,
					summary,
					summarySource,
					summaryUrl,
					imageUrl,
					externalUrls,
					mbTags
				},
				transientError
			};
		};

		return await Promise.race([run(), timeoutPromise]);
	} catch {
		return {
			meta: createEmptyEntityMeta(params.mbid),
			transientError: true
		};
	} finally {
		clearTimeout(timer);
	}
}

const inFlightEntityMetadata = new Map<string, Promise<ResolvedEntityMeta | null>>();
const queuedEntityMetadataKeys = new Set<string>();
const pendingEntityMetadataQueue: Array<{ key: string; params: EntityMetadataLookupParams }> = [];
let entityMetadataDrainPromise: Promise<void> | null = null;

function entityMetadataCacheKey(
	entityType: 'artist' | 'album' | 'track',
	normalizedKey: string
): string {
	return `${entityType}:${normalizedKey}`;
}

async function persistEntityMetadata(
	params: EntityMetadataLookupParams,
	fetched: ResolvedEntityMeta,
	now: Date
): Promise<void> {
	const isHit = Boolean(
		fetched.summary || fetched.imageUrl || fetched.mbid || fetched.mbTags.length > 0
	);
	const expiresAt = new Date(
		now.getTime() + (isHit ? ENTITY_META_HIT_TTL_MS : ENTITY_META_MISS_TTL_MS)
	);

	await db
		.insert(entityMetadata)
		.values({
			entityType: params.entityType,
			normalizedKey: params.normalizedKey,
			displayName: params.displayName,
			secondaryName: params.secondaryName ?? '',
			mbid: fetched.mbid,
			summary: fetched.summary,
			summarySource: fetched.summarySource,
			summaryUrl: fetched.summaryUrl,
			imageUrl: fetched.imageUrl,
			externalUrlsJson: JSON.stringify(fetched.externalUrls),
			mbTagsJson: JSON.stringify(fetched.mbTags),
			fetchedAt: now,
			expiresAt
		})
		.onConflictDoUpdate({
			target: [entityMetadata.entityType, entityMetadata.normalizedKey],
			set: {
				displayName: params.displayName,
				secondaryName: params.secondaryName ?? '',
				mbid: fetched.mbid,
				summary: fetched.summary,
				summarySource: fetched.summarySource,
				summaryUrl: fetched.summaryUrl,
				imageUrl: fetched.imageUrl,
				externalUrlsJson: JSON.stringify(fetched.externalUrls),
				mbTagsJson: JSON.stringify(fetched.mbTags),
				fetchedAt: now,
				expiresAt
			}
		});
}

function refreshEntityMetadata(
	params: EntityMetadataLookupParams,
	fallbackMeta: ResolvedEntityMeta | null = null
): Promise<ResolvedEntityMeta | null> {
	const cacheKey = entityMetadataCacheKey(params.entityType, params.normalizedKey);
	const existing = inFlightEntityMetadata.get(cacheKey);
	if (existing) return existing;

	const job = (async (): Promise<ResolvedEntityMeta | null> => {
		const result = await fetchEntityMetadataFromUpstream(params);
		if (result.transientError) {
			return fallbackMeta;
		}
		await persistEntityMetadata(params, result.meta, new Date());
		return result.meta;
	})().finally(() => {
		inFlightEntityMetadata.delete(cacheKey);
	});

	inFlightEntityMetadata.set(cacheKey, job);
	return job;
}

function startEntityMetadataQueueDrain(): void {
	if (entityMetadataDrainPromise) return;
	entityMetadataDrainPromise = (async () => {
		try {
			while (pendingEntityMetadataQueue.length > 0) {
				const item = pendingEntityMetadataQueue.shift()!;
				queuedEntityMetadataKeys.delete(item.key);
				if (process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH === '1') {
					continue;
				}
				if (inFlightEntityMetadata.has(item.key)) {
					continue;
				}
				try {
					await refreshEntityMetadata(item.params);
				} catch {
					// Background refresh errors are non-fatal
				}
			}
		} finally {
			entityMetadataDrainPromise = null;
			if (pendingEntityMetadataQueue.length > 0) {
				startEntityMetadataQueueDrain();
			}
		}
	})();
}

export function queueEntityMetadataRefresh(params: EntityMetadataLookupParams): boolean {
	if (process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH === '1') return false;
	if (!params.normalizedKey) return false;

	const cacheKey = entityMetadataCacheKey(params.entityType, params.normalizedKey);
	if (inFlightEntityMetadata.has(cacheKey) || queuedEntityMetadataKeys.has(cacheKey)) {
		return false;
	}
	if (
		inFlightEntityMetadata.size + pendingEntityMetadataQueue.length >=
		MAX_PENDING_ENTITY_METADATA_LOOKUPS
	) {
		return false;
	}

	queuedEntityMetadataKeys.add(cacheKey);
	pendingEntityMetadataQueue.push({ key: cacheKey, params });
	startEntityMetadataQueueDrain();
	return true;
}

export async function waitForPendingEntityMetadataRefreshesForTest(): Promise<void> {
	while (
		entityMetadataDrainPromise ||
		pendingEntityMetadataQueue.length > 0 ||
		inFlightEntityMetadata.size > 0
	) {
		const pending: Promise<unknown>[] = [];
		if (entityMetadataDrainPromise) pending.push(entityMetadataDrainPromise);
		for (const p of inFlightEntityMetadata.values()) {
			pending.push(p);
		}
		if (pending.length === 0) break;
		await Promise.allSettled(pending);
	}
}

export async function getCachedEntityMetadataOrQueueRefresh(
	params: EntityMetadataLookupParams
): Promise<ResolvedEntityMeta | null> {
	if (!params.normalizedKey) return null;

	const now = new Date();
	const [cached] = await db
		.select()
		.from(entityMetadata)
		.where(
			and(
				eq(entityMetadata.entityType, params.entityType),
				eq(entityMetadata.normalizedKey, params.normalizedKey)
			)
		)
		.limit(1);

	if (cached && cached.expiresAt.getTime() > now.getTime()) {
		return mapEntityMetadataRow(cached);
	}

	queueEntityMetadataRefresh({
		...params,
		mbid: params.mbid ?? cached?.mbid ?? null
	});
	return cached ? mapEntityMetadataRow(cached) : null;
}

export async function resolveCachedEntityMetadata(
	params: EntityMetadataLookupParams
): Promise<ResolvedEntityMeta | null> {
	if (!params.normalizedKey) return null;

	const now = new Date();
	const [cached] = await db
		.select()
		.from(entityMetadata)
		.where(
			and(
				eq(entityMetadata.entityType, params.entityType),
				eq(entityMetadata.normalizedKey, params.normalizedKey)
			)
		)
		.limit(1);

	const mappedCached = cached ? mapEntityMetadataRow(cached) : null;
	if (cached && cached.expiresAt.getTime() > now.getTime()) {
		return mappedCached;
	}

	if (process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH === '1') {
		return mappedCached;
	}

	return refreshEntityMetadata(
		{
			...params,
			mbid: params.mbid ?? cached?.mbid ?? null
		},
		mappedCached
	);
}

export interface EntityListenerItem {
	handle: string;
	username: string | null;
	display_name: string;
	avatar_url: string | null;
	plays: number;
}

export interface EntityPlayItem {
	id: string;
	track: string;
	artist: string;
	album: string;
	cover_url: string | null;
	listened_at: string;
	listen_url: string;
	actor: {
		handle: string;
		username: string | null;
		display_name: string;
		avatar_url: string | null;
	};
}

export interface EntityTopAlbumItem {
	release_id: string;
	album: string;
	artist: string;
	release_year: number | null;
	cover_url: string | null;
	plays: number;
}

export interface EntityTopTrackItem {
	track: string;
	artist: string;
	album: string;
	normalized_track_key: string;
	duration_ms: number | null;
	plays: number;
}

export interface EntityInfoDto {
	entity_type: 'artist' | 'album' | 'track';
	artist: string;
	album: string | null;
	track: string | null;
	release_id: string | null;
	release_year: number | null;
	duration_ms: number | null;
	cover_url: string | null;
	image_url: string | null;
	mbids: {
		artist_mbid: string | null;
		release_mbid: string | null;
		release_group_mbid: string | null;
		recording_mbid: string | null;
	};
	isrc: string | null;
	bio: {
		summary: string;
		source: string | null;
		url: string | null;
	} | null;
	external_urls: Record<string, string>;
	stats: {
		total_plays: number;
		total_listeners: number;
		love_count?: number;
		viewer_plays: number | null;
		viewer_loved?: boolean | null;
	};
	tags: Array<{ tag: string; count: number; source: 'community' | 'personal' }>;
	viewer_tags: string[] | null;
	top_listeners: EntityListenerItem[];
	top_albums: EntityTopAlbumItem[];
	top_tracks: EntityTopTrackItem[];
	recent_plays: EntityPlayItem[];
}

function clampLimit(raw: number | null | undefined, min: number, max: number, fallback: number) {
	if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
	return Math.min(max, Math.max(min, Math.floor(raw)));
}

function buildListenUrlForRow(
	origin: string,
	row: {
		id: string;
		username?: string | null;
		actorHandle: string;
		actorUri: string;
		isLocal: boolean;
		atprotoUri: string | null;
	}
): string {
	const path = listenPermalinkHref({
		id: row.id,
		username: row.username,
		actorHandle: row.actorHandle,
		actorUri: row.actorUri,
		isLocal: row.isLocal,
		atprotoUri: row.atprotoUri
	});
	return `${origin}${path}`;
}

async function resolveEntityTagFields(params: {
	entityType: TagEntityType;
	artist: string;
	album?: string | null;
	track?: string | null;
	mbTags: string[] | undefined;
	viewerActorId?: string | null;
}): Promise<{
	tags: Array<{ tag: string; count: number; source: 'community' | 'personal' }>;
	viewerTags: string[] | null;
}> {
	const fallbackTags = (params.mbTags ?? []).map((tag, idx, arr) => ({
		tag,
		count: arr.length - idx,
		source: 'community' as const
	}));
	const entity = buildEntityTagKey({
		entityType: params.entityType,
		artist: params.artist,
		album: params.album,
		track: params.track
	});
	if (!entity) {
		return { tags: fallbackTags, viewerTags: params.viewerActorId ? [] : null };
	}
	const personal = await getEntityPersonalTags({
		entityType: params.entityType,
		normalizedEntityKey: entity.normalizedKey,
		viewerActorId: params.viewerActorId ?? null
	});
	const seen = new Set<string>();
	const merged: Array<{ tag: string; count: number; source: 'community' | 'personal' }> = [];
	for (const t of personal.userTags) {
		const key = t.tag.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		merged.push({ tag: t.tag, count: t.count, source: 'personal' });
	}
	for (const t of fallbackTags) {
		const key = t.tag.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		merged.push(t);
	}
	return { tags: merged, viewerTags: personal.viewerTags };
}

export async function getArtistEntityInfo(
	rawArtist: string,
	options?: {
		period?: StatsPeriod;
		recentLimit?: number;
		viewerActorId?: string | null;
		origin?: string;
	}
): Promise<EntityInfoDto | null> {
	const decodedArtist = safeDecodeParam(rawArtist);
	if (!decodedArtist) return null;

	const origin = getPublicOrigin(options?.origin);
	const period = parseEntityPeriod(options?.period);
	const since = getStatsPeriodSince(period);
	const recentLimit = clampLimit(options?.recentLimit, 1, 50, 20);
	const normArtistKey = normalizeKeyPart(decodedArtist);

	const artistMatch = normArtistKey
		? eq(scrobbles.normalizedArtistKey, normArtistKey)
		: sql`lower(${scrobbles.artistName}) = ${decodedArtist.toLowerCase()}`;

	const visibleBase = and(artistMatch, inArray(scrobbles.visibility, VISIBLE_ENTITY_SCOPES));

	const [canonicalRow] = await db
		.select({
			artistName: scrobbles.artistName,
			cnt: sql<number>`count(*)`.as('cnt')
		})
		.from(scrobbles)
		.where(visibleBase)
		.groupBy(scrobbles.artistName)
		.orderBy(desc(sql`count(*)`))
		.limit(1);

	if (!canonicalRow) return null;

	const canonicalArtist = canonicalRow.artistName;
	const periodFilter = since ? and(visibleBase, gte(scrobbles.listenedAt, since)) : visibleBase;

	const [summaryRow, topListenersRows, topAlbumsRows, topTracksRows, recentRows, viewerPlayRow] =
		await Promise.all([
			db
				.select({
					totalPlays: sql<number>`count(*)`,
					totalListeners: sql<number>`count(distinct ${scrobbles.actorId})`
				})
				.from(scrobbles)
				.where(periodFilter)
				.then((r) => r[0]),
			db
				.select({
					handle: actors.handle,
					username: localAccounts.username,
					displayName: actors.displayName,
					avatarUrl: actors.avatarUrl,
					uri: actors.uri,
					isLocal: actors.isLocal,
					plays: sql<number>`count(*)`.as('plays')
				})
				.from(scrobbles)
				.innerJoin(actors, eq(scrobbles.actorId, actors.id))
				.leftJoin(localAccounts, eq(actors.id, localAccounts.actorId))
				.where(periodFilter)
				.groupBy(actors.id)
				.orderBy(desc(sql`count(*)`), asc(actors.handle))
				.limit(10),
			db
				.select({
					releaseId: releases.id,
					albumName: releases.albumName,
					artistName: releases.artistName,
					releaseYear: releases.releaseYear,
					coverUrl: releases.coverUrl,
					plays: sql<number>`count(*)`.as('plays')
				})
				.from(scrobbles)
				.innerJoin(releases, eq(scrobbles.releaseId, releases.id))
				.where(and(periodFilter, sql`trim(${releases.albumName}) != ''`))
				.groupBy(releases.id)
				.orderBy(desc(sql`count(*)`), asc(releases.albumName))
				.limit(12),
			db
				.select({
					trackName: scrobbles.trackName,
					artistName: scrobbles.artistName,
					albumName: scrobbles.albumName,
					normalizedTrackKey: scrobbles.normalizedTrackKey,
					durationMs: scrobbles.durationMs,
					plays: sql<number>`count(*)`.as('plays')
				})
				.from(scrobbles)
				.where(periodFilter)
				.groupBy(scrobbles.normalizedTrackKey)
				.orderBy(desc(sql`count(*)`), asc(scrobbles.trackName))
				.limit(15),
			db
				.select({
					id: scrobbles.id,
					trackName: scrobbles.trackName,
					artistName: scrobbles.artistName,
					albumName: scrobbles.albumName,
					listenedAt: scrobbles.listenedAt,
					atprotoUri: scrobbles.atprotoUri,
					releaseId: scrobbles.releaseId,
					coverUrl: releases.coverUrl,
					actorHandle: actors.handle,
					username: localAccounts.username,
					displayName: actors.displayName,
					avatarUrl: actors.avatarUrl,
					actorUri: actors.uri,
					isLocal: actors.isLocal
				})
				.from(scrobbles)
				.innerJoin(actors, eq(scrobbles.actorId, actors.id))
				.leftJoin(localAccounts, eq(actors.id, localAccounts.actorId))
				.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
				.where(periodFilter)
				.orderBy(desc(scrobbles.listenedAt), desc(scrobbles.id))
				.limit(recentLimit),
			options?.viewerActorId
				? db
						.select({ total: sql<number>`count(*)` })
						.from(scrobbles)
						.where(
							and(
								artistMatch,
								eq(scrobbles.actorId, options.viewerActorId),
								...(since ? [gte(scrobbles.listenedAt, since)] : [])
							)
						)
						.then((r) => Number(r[0]?.total ?? 0))
				: Promise.resolve(null)
		]);

	const missingIds = [
		...topAlbumsRows.filter((a) => !a.coverUrl).map((a) => a.releaseId),
		...recentRows.filter((r) => r.releaseId && !r.coverUrl).map((r) => r.releaseId!)
	];
	if (missingIds.length > 0) {
		queueMissingArtworkLookups(missingIds, 5);
	}

	const meta = await getCachedEntityMetadataOrQueueRefresh({
		entityType: 'artist',
		normalizedKey: normArtistKey || decodedArtist.toLowerCase(),
		displayName: canonicalArtist
	});

	const { tags: entityTags, viewerTags } = await resolveEntityTagFields({
		entityType: 'artist',
		artist: canonicalArtist,
		mbTags: meta?.mbTags,
		viewerActorId: options?.viewerActorId
	});

	const fallbackCover =
		topAlbumsRows.find((a) => Boolean(a.coverUrl))?.coverUrl ??
		recentRows.find((r) => Boolean(r.coverUrl))?.coverUrl ??
		null;

	const imageUrl = meta?.imageUrl ?? fallbackCover;

	return {
		entity_type: 'artist',
		artist: canonicalArtist,
		album: null,
		track: null,
		release_id: null,
		release_year: null,
		duration_ms: null,
		cover_url: fallbackCover,
		image_url: imageUrl,
		mbids: {
			artist_mbid: meta?.mbid ?? null,
			release_mbid: null,
			release_group_mbid: null,
			recording_mbid: null
		},
		isrc: null,
		bio: meta?.summary
			? {
					summary: meta.summary,
					source: meta.summarySource,
					url: meta.summaryUrl
				}
			: null,
		external_urls: meta?.externalUrls ?? {},
		stats: {
			total_plays: Number(summaryRow?.totalPlays ?? 0),
			total_listeners: Number(summaryRow?.totalListeners ?? 0),
			viewer_plays: viewerPlayRow,
			viewer_loved: null
		},
		tags: entityTags,
		viewer_tags: viewerTags,
		top_listeners: topListenersRows.map((l) => ({
			handle: l.handle,
			username: l.username ?? extractLocalUsernameFromUri(l.uri, l.isLocal),
			display_name: l.displayName || l.handle,
			avatar_url: l.avatarUrl,
			plays: Number(l.plays)
		})),
		top_albums: topAlbumsRows.map((a) => ({
			release_id: a.releaseId,
			album: a.albumName,
			artist: a.artistName,
			release_year: a.releaseYear ?? null,
			cover_url: a.coverUrl ?? null,
			plays: Number(a.plays)
		})),
		top_tracks: topTracksRows.map((t) => ({
			track: t.trackName,
			artist: t.artistName,
			album: t.albumName,
			normalized_track_key: t.normalizedTrackKey,
			duration_ms: t.durationMs ?? null,
			plays: Number(t.plays)
		})),
		recent_plays: recentRows.map((r) => {
			const username = r.username ?? extractLocalUsernameFromUri(r.actorUri, r.isLocal);
			return {
				id: r.id,
				track: r.trackName,
				artist: r.artistName,
				album: r.albumName,
				cover_url: r.coverUrl ?? null,
				listened_at: r.listenedAt.toISOString(),
				listen_url: buildListenUrlForRow(origin, {
					id: r.id,
					username,
					actorHandle: r.actorHandle,
					actorUri: r.actorUri,
					isLocal: r.isLocal,
					atprotoUri: r.atprotoUri
				}),
				actor: {
					handle: r.actorHandle,
					username,
					display_name: r.displayName || r.actorHandle,
					avatar_url: r.avatarUrl
				}
			};
		})
	};
}

export async function getAlbumEntityInfo(
	rawArtist: string,
	rawAlbum: string,
	options?: {
		period?: StatsPeriod;
		recentLimit?: number;
		viewerActorId?: string | null;
		origin?: string;
	}
): Promise<EntityInfoDto | null> {
	const decodedArtist = safeDecodeParam(rawArtist);
	const decodedAlbum = safeDecodeParam(rawAlbum);
	if (!decodedArtist || !decodedAlbum) return null;

	const origin = getPublicOrigin(options?.origin);
	const period = parseEntityPeriod(options?.period);
	const since = getStatsPeriodSince(period);
	const recentLimit = clampLimit(options?.recentLimit, 1, 50, 20);
	const normAlbumKey = normalizeAlbumKey(decodedArtist, decodedAlbum);
	const normArtistKey = normalizeKeyPart(decodedArtist);

	const [releaseRow] = await db
		.select()
		.from(releases)
		.where(eq(releases.normalizedKey, normAlbumKey))
		.limit(1);

	const albumScrobbleMatch = releaseRow
		? eq(scrobbles.releaseId, releaseRow.id)
		: and(
				normArtistKey
					? eq(scrobbles.normalizedArtistKey, normArtistKey)
					: sql`lower(${scrobbles.artistName}) = ${decodedArtist.toLowerCase()}`,
				sql`lower(${scrobbles.albumName}) = ${decodedAlbum.toLowerCase()}`
			);

	const visibleBase = and(albumScrobbleMatch, inArray(scrobbles.visibility, VISIBLE_ENTITY_SCOPES));

	const [canonicalPlay] = await db
		.select({
			artistName: scrobbles.artistName,
			albumName: scrobbles.albumName
		})
		.from(scrobbles)
		.where(visibleBase)
		.orderBy(desc(scrobbles.listenedAt))
		.limit(1);

	if (!canonicalPlay) return null;

	const canonicalArtist = releaseRow?.artistName || canonicalPlay.artistName;
	const canonicalAlbum = releaseRow?.albumName || canonicalPlay.albumName;
	const periodFilter = since ? and(visibleBase, gte(scrobbles.listenedAt, since)) : visibleBase;

	const [summaryRow, topListenersRows, topTracksRows, recentRows, viewerPlayRow] =
		await Promise.all([
			db
				.select({
					totalPlays: sql<number>`count(*)`,
					totalListeners: sql<number>`count(distinct ${scrobbles.actorId})`
				})
				.from(scrobbles)
				.where(periodFilter)
				.then((r) => r[0]),
			db
				.select({
					handle: actors.handle,
					username: localAccounts.username,
					displayName: actors.displayName,
					avatarUrl: actors.avatarUrl,
					uri: actors.uri,
					isLocal: actors.isLocal,
					plays: sql<number>`count(*)`.as('plays')
				})
				.from(scrobbles)
				.innerJoin(actors, eq(scrobbles.actorId, actors.id))
				.leftJoin(localAccounts, eq(actors.id, localAccounts.actorId))
				.where(periodFilter)
				.groupBy(actors.id)
				.orderBy(desc(sql`count(*)`), asc(actors.handle))
				.limit(10),
			db
				.select({
					trackName: scrobbles.trackName,
					artistName: scrobbles.artistName,
					albumName: scrobbles.albumName,
					normalizedTrackKey: scrobbles.normalizedTrackKey,
					durationMs: scrobbles.durationMs,
					plays: sql<number>`count(*)`.as('plays')
				})
				.from(scrobbles)
				.where(periodFilter)
				.groupBy(scrobbles.normalizedTrackKey)
				.orderBy(desc(sql`count(*)`), asc(scrobbles.trackName))
				.limit(30),
			db
				.select({
					id: scrobbles.id,
					trackName: scrobbles.trackName,
					artistName: scrobbles.artistName,
					albumName: scrobbles.albumName,
					listenedAt: scrobbles.listenedAt,
					atprotoUri: scrobbles.atprotoUri,
					releaseId: scrobbles.releaseId,
					coverUrl: releases.coverUrl,
					actorHandle: actors.handle,
					username: localAccounts.username,
					displayName: actors.displayName,
					avatarUrl: actors.avatarUrl,
					actorUri: actors.uri,
					isLocal: actors.isLocal
				})
				.from(scrobbles)
				.innerJoin(actors, eq(scrobbles.actorId, actors.id))
				.leftJoin(localAccounts, eq(actors.id, localAccounts.actorId))
				.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
				.where(periodFilter)
				.orderBy(desc(scrobbles.listenedAt), desc(scrobbles.id))
				.limit(recentLimit),
			options?.viewerActorId
				? db
						.select({ total: sql<number>`count(*)` })
						.from(scrobbles)
						.where(
							and(
								albumScrobbleMatch,
								eq(scrobbles.actorId, options.viewerActorId),
								...(since ? [gte(scrobbles.listenedAt, since)] : [])
							)
						)
						.then((r) => Number(r[0]?.total ?? 0))
				: Promise.resolve(null)
		]);

	if (releaseRow && !releaseRow.coverUrl) {
		queueMissingArtworkLookups([releaseRow.id], 1);
	}

	let releaseGroupMbid: string | null = null;
	if (releaseRow?.metadataJson) {
		try {
			const parsed = JSON.parse(releaseRow.metadataJson) as { releaseGroupMbid?: unknown };
			if (typeof parsed.releaseGroupMbid === 'string' && parsed.releaseGroupMbid) {
				releaseGroupMbid = parsed.releaseGroupMbid;
			}
		} catch {
			// Ignore malformed release metadata JSON
		}
	}

	const meta = await getCachedEntityMetadataOrQueueRefresh({
		entityType: 'album',
		normalizedKey: normAlbumKey,
		displayName: canonicalAlbum,
		secondaryName: canonicalArtist,
		mbid: releaseGroupMbid
	});

	const { tags: entityTags, viewerTags } = await resolveEntityTagFields({
		entityType: 'album',
		artist: canonicalArtist,
		album: canonicalAlbum,
		mbTags: meta?.mbTags,
		viewerActorId: options?.viewerActorId
	});

	const coverUrl = releaseRow?.coverUrl ?? meta?.imageUrl ?? null;

	return {
		entity_type: 'album',
		artist: canonicalArtist,
		album: canonicalAlbum,
		track: null,
		release_id: releaseRow?.id ?? null,
		release_year: releaseRow?.releaseYear ?? null,
		duration_ms: null,
		cover_url: coverUrl,
		image_url: coverUrl,
		mbids: {
			artist_mbid: null,
			release_mbid: releaseRow?.mbid ?? null,
			release_group_mbid: releaseGroupMbid ?? meta?.mbid ?? null,
			recording_mbid: null
		},
		isrc: null,
		bio: meta?.summary
			? {
					summary: meta.summary,
					source: meta.summarySource,
					url: meta.summaryUrl
				}
			: null,
		external_urls: meta?.externalUrls ?? {},
		stats: {
			total_plays: Number(summaryRow?.totalPlays ?? 0),
			total_listeners: Number(summaryRow?.totalListeners ?? 0),
			viewer_plays: viewerPlayRow,
			viewer_loved: null
		},
		tags: entityTags,
		viewer_tags: viewerTags,
		top_listeners: topListenersRows.map((l) => ({
			handle: l.handle,
			username: l.username ?? extractLocalUsernameFromUri(l.uri, l.isLocal),
			display_name: l.displayName || l.handle,
			avatar_url: l.avatarUrl,
			plays: Number(l.plays)
		})),
		top_albums: [],
		top_tracks: topTracksRows.map((t) => ({
			track: t.trackName,
			artist: t.artistName,
			album: t.albumName,
			normalized_track_key: t.normalizedTrackKey,
			duration_ms: t.durationMs ?? null,
			plays: Number(t.plays)
		})),
		recent_plays: recentRows.map((r) => {
			const username = r.username ?? extractLocalUsernameFromUri(r.actorUri, r.isLocal);
			return {
				id: r.id,
				track: r.trackName,
				artist: r.artistName,
				album: r.albumName,
				cover_url: r.coverUrl ?? coverUrl,
				listened_at: r.listenedAt.toISOString(),
				listen_url: buildListenUrlForRow(origin, {
					id: r.id,
					username,
					actorHandle: r.actorHandle,
					actorUri: r.actorUri,
					isLocal: r.isLocal,
					atprotoUri: r.atprotoUri
				}),
				actor: {
					handle: r.actorHandle,
					username,
					display_name: r.displayName || r.actorHandle,
					avatar_url: r.avatarUrl
				}
			};
		})
	};
}

export async function getTrackEntityInfo(
	rawArtist: string,
	rawTrack: string,
	options?: {
		period?: StatsPeriod;
		recentLimit?: number;
		viewerActorId?: string | null;
		origin?: string;
	}
): Promise<EntityInfoDto | null> {
	const decodedArtist = safeDecodeParam(rawArtist);
	const decodedTrack = safeDecodeParam(rawTrack);
	if (!decodedArtist || !decodedTrack) return null;

	const origin = getPublicOrigin(options?.origin);
	const period = parseEntityPeriod(options?.period);
	const since = getStatsPeriodSince(period);
	const recentLimit = clampLimit(options?.recentLimit, 1, 50, 20);
	const normTrackKey = normalizeTrackKey(decodedArtist, decodedTrack);

	const visibleBase = and(
		eq(scrobbles.normalizedTrackKey, normTrackKey),
		inArray(scrobbles.visibility, VISIBLE_ENTITY_SCOPES)
	);

	const [canonicalRow] = await db
		.select({
			trackName: scrobbles.trackName,
			artistName: scrobbles.artistName,
			durationMs: scrobbles.durationMs,
			recordingMbid: scrobbles.recordingMbid
		})
		.from(scrobbles)
		.where(visibleBase)
		.orderBy(desc(scrobbles.listenedAt))
		.limit(1);

	if (!canonicalRow) return null;

	const periodFilter = since ? and(visibleBase, gte(scrobbles.listenedAt, since)) : visibleBase;

	const [
		summaryRow,
		loveRow,
		viewerLoveRow,
		topAlbumRow,
		topListenersRows,
		recentRows,
		viewerPlayRow
	] = await Promise.all([
		db
			.select({
				totalPlays: sql<number>`count(*)`,
				totalListeners: sql<number>`count(distinct ${scrobbles.actorId})`
			})
			.from(scrobbles)
			.where(periodFilter)
			.then((r) => r[0]),
		db
			.select({ loveCount: sql<number>`count(*)` })
			.from(trackFeedback)
			.where(
				and(
					eq(trackFeedback.normalizedTrackKey, normTrackKey),
					eq(trackFeedback.score, 1),
					inArray(trackFeedback.visibility, VISIBLE_ENTITY_SCOPES)
				)
			)
			.then((r) => r[0]),
		options?.viewerActorId
			? db
					.select({ id: trackFeedback.id })
					.from(trackFeedback)
					.where(
						and(
							eq(trackFeedback.actorId, options.viewerActorId),
							eq(trackFeedback.normalizedTrackKey, normTrackKey),
							eq(trackFeedback.score, 1)
						)
					)
					.limit(1)
					.then((r) => r.length > 0)
			: Promise.resolve(null),
		db
			.select({
				releaseId: releases.id,
				albumName: releases.albumName,
				releaseYear: releases.releaseYear,
				releaseMbid: releases.mbid,
				coverUrl: releases.coverUrl,
				plays: sql<number>`count(*)`.as('plays')
			})
			.from(scrobbles)
			.innerJoin(releases, eq(scrobbles.releaseId, releases.id))
			.where(and(visibleBase, sql`trim(${releases.albumName}) != ''`))
			.groupBy(releases.id)
			.orderBy(desc(sql`count(*)`))
			.limit(1)
			.then((r) => r[0] ?? null),
		db
			.select({
				handle: actors.handle,
				username: localAccounts.username,
				displayName: actors.displayName,
				avatarUrl: actors.avatarUrl,
				uri: actors.uri,
				isLocal: actors.isLocal,
				plays: sql<number>`count(*)`.as('plays')
			})
			.from(scrobbles)
			.innerJoin(actors, eq(scrobbles.actorId, actors.id))
			.leftJoin(localAccounts, eq(actors.id, localAccounts.actorId))
			.where(periodFilter)
			.groupBy(actors.id)
			.orderBy(desc(sql`count(*)`), asc(actors.handle))
			.limit(10),
		db
			.select({
				id: scrobbles.id,
				trackName: scrobbles.trackName,
				artistName: scrobbles.artistName,
				albumName: scrobbles.albumName,
				listenedAt: scrobbles.listenedAt,
				atprotoUri: scrobbles.atprotoUri,
				releaseId: scrobbles.releaseId,
				coverUrl: releases.coverUrl,
				actorHandle: actors.handle,
				username: localAccounts.username,
				displayName: actors.displayName,
				avatarUrl: actors.avatarUrl,
				actorUri: actors.uri,
				isLocal: actors.isLocal
			})
			.from(scrobbles)
			.innerJoin(actors, eq(scrobbles.actorId, actors.id))
			.leftJoin(localAccounts, eq(actors.id, localAccounts.actorId))
			.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
			.where(periodFilter)
			.orderBy(desc(scrobbles.listenedAt), desc(scrobbles.id))
			.limit(recentLimit),
		options?.viewerActorId
			? db
					.select({ total: sql<number>`count(*)` })
					.from(scrobbles)
					.where(
						and(
							eq(scrobbles.normalizedTrackKey, normTrackKey),
							eq(scrobbles.actorId, options.viewerActorId),
							...(since ? [gte(scrobbles.listenedAt, since)] : [])
						)
					)
					.then((r) => Number(r[0]?.total ?? 0))
			: Promise.resolve(null)
	]);

	if (topAlbumRow && !topAlbumRow.coverUrl) {
		queueMissingArtworkLookups([topAlbumRow.releaseId], 1);
	}

	const meta = await getCachedEntityMetadataOrQueueRefresh({
		entityType: 'track',
		normalizedKey: normTrackKey,
		displayName: canonicalRow.trackName,
		secondaryName: canonicalRow.artistName,
		mbid: canonicalRow.recordingMbid
	});

	const { tags: entityTags, viewerTags } = await resolveEntityTagFields({
		entityType: 'track',
		artist: canonicalRow.artistName,
		track: canonicalRow.trackName,
		mbTags: meta?.mbTags,
		viewerActorId: options?.viewerActorId
	});

	const coverUrl =
		topAlbumRow?.coverUrl ??
		recentRows.find((r) => Boolean(r.coverUrl))?.coverUrl ??
		meta?.imageUrl ??
		null;

	return {
		entity_type: 'track',
		artist: canonicalRow.artistName,
		album: topAlbumRow?.albumName ?? null,
		track: canonicalRow.trackName,
		release_id: topAlbumRow?.releaseId ?? null,
		release_year: topAlbumRow?.releaseYear ?? null,
		duration_ms: canonicalRow.durationMs ?? null,
		cover_url: coverUrl,
		image_url: coverUrl,
		mbids: {
			artist_mbid: null,
			release_mbid: topAlbumRow?.releaseMbid ?? null,
			release_group_mbid: null,
			recording_mbid: canonicalRow.recordingMbid ?? meta?.mbid ?? null
		},
		isrc: null,
		bio: meta?.summary
			? {
					summary: meta.summary,
					source: meta.summarySource,
					url: meta.summaryUrl
				}
			: null,
		external_urls: meta?.externalUrls ?? {},
		stats: {
			total_plays: Number(summaryRow?.totalPlays ?? 0),
			total_listeners: Number(summaryRow?.totalListeners ?? 0),
			love_count: Number(loveRow?.loveCount ?? 0),
			viewer_plays: viewerPlayRow,
			viewer_loved: viewerLoveRow
		},
		tags: entityTags,
		viewer_tags: viewerTags,
		top_listeners: topListenersRows.map((l) => ({
			handle: l.handle,
			username: l.username ?? extractLocalUsernameFromUri(l.uri, l.isLocal),
			display_name: l.displayName || l.handle,
			avatar_url: l.avatarUrl,
			plays: Number(l.plays)
		})),
		top_albums: [],
		top_tracks: [],
		recent_plays: recentRows.map((r) => {
			const username = r.username ?? extractLocalUsernameFromUri(r.actorUri, r.isLocal);
			return {
				id: r.id,
				track: r.trackName,
				artist: r.artistName,
				album: r.albumName,
				cover_url: r.coverUrl ?? coverUrl,
				listened_at: r.listenedAt.toISOString(),
				listen_url: buildListenUrlForRow(origin, {
					id: r.id,
					username,
					actorHandle: r.actorHandle,
					actorUri: r.actorUri,
					isLocal: r.isLocal,
					atprotoUri: r.atprotoUri
				}),
				actor: {
					handle: r.actorHandle,
					username,
					display_name: r.displayName || r.actorHandle,
					avatar_url: r.avatarUrl
				}
			};
		})
	};
}

function parseArtistMbidsJson(
	rawJson: string | null | undefined
): Array<{ name: string; mbid?: string | null }> {
	if (!rawJson) return [];
	try {
		const parsed = JSON.parse(rawJson) as unknown;
		if (!Array.isArray(parsed)) return [];
		const out: Array<{ name: string; mbid?: string | null }> = [];
		for (const entry of parsed) {
			if (!entry || typeof entry !== 'object') continue;
			const name = (entry as { name?: unknown }).name;
			const mbid = (entry as { mbid?: unknown }).mbid;
			if (typeof name !== 'string' || !name.trim()) continue;
			out.push({ name: name.trim(), mbid: typeof mbid === 'string' ? mbid : null });
		}
		return out;
	} catch {
		return [];
	}
}

export interface SingleListenDetailDto {
	id: string;
	track: string;
	artist: string;
	album: string;
	album_artist: string | null;
	duration_ms: number | null;
	cover_url: string | null;
	listened_at: string;
	updated_at: string | null;
	source: string;
	media_player: string | null;
	visibility: ScrobbleVisibility;
	recording_mbid: string | null;
	release_mbid: string | null;
	track_mbid: string | null;
	artist_mbids: Array<{ name: string; mbid?: string | null }>;
	isrc: string | null;
	origin_url: string | null;
	ap_activity_uri: string | null;
	atproto_uri: string | null;
	permalink_url: string;
	actor: {
		id: string;
		handle: string;
		username: string | null;
		display_name: string;
		avatar_url: string | null;
		uri: string;
		is_local: boolean;
		instance_domain: string | null;
	};
	loved_by_viewer: boolean;
}

export async function getSingleListenDetail(
	scrobbleId: string,
	options?: {
		viewerActorId?: string | null;
		origin?: string;
		expectedActorId?: string;
	}
): Promise<SingleListenDetailDto | null> {
	const id = scrobbleId.trim();
	if (!id) return null;

	const [row] = await db
		.select({
			scrobble: scrobbles,
			releaseCoverUrl: releases.coverUrl,
			releaseMbid: releases.mbid,
			actorId: actors.id,
			actorHandle: actors.handle,
			actorDisplayName: actors.displayName,
			actorAvatarUrl: actors.avatarUrl,
			actorUri: actors.uri,
			isLocal: actors.isLocal,
			username: localAccounts.username,
			instanceDomain: localAccounts.instanceDomain
		})
		.from(scrobbles)
		.innerJoin(actors, eq(scrobbles.actorId, actors.id))
		.leftJoin(localAccounts, eq(actors.id, localAccounts.actorId))
		.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
		.where(eq(scrobbles.id, id))
		.limit(1);

	if (!row) return null;
	if (options?.expectedActorId && row.actorId !== options.expectedActorId) {
		return null;
	}

	const vis = row.scrobble.visibility as ScrobbleVisibility;
	if (vis === 'followers') {
		const allowed = await isAcceptedFollower(options?.viewerActorId, row.actorId);
		if (!allowed) return null;
	}

	let lovedByViewer = false;
	if (options?.viewerActorId) {
		const [fb] = await db
			.select({ id: trackFeedback.id })
			.from(trackFeedback)
			.where(
				and(
					eq(trackFeedback.actorId, options.viewerActorId),
					eq(trackFeedback.normalizedTrackKey, row.scrobble.normalizedTrackKey),
					eq(trackFeedback.score, 1)
				)
			)
			.limit(1);
		lovedByViewer = Boolean(fb);
	}

	if (row.scrobble.releaseId && !row.releaseCoverUrl) {
		queueMissingArtworkLookups([row.scrobble.releaseId], 1);
	}

	const origin = getPublicOrigin(options?.origin);
	const username = row.username ?? extractLocalUsernameFromUri(row.actorUri, row.isLocal);
	const permalinkUrl = buildListenUrlForRow(origin, {
		id: row.scrobble.id,
		username,
		actorHandle: row.actorHandle,
		actorUri: row.actorUri,
		isLocal: row.isLocal,
		atprotoUri: row.scrobble.atprotoUri
	});

	return {
		id: row.scrobble.id,
		track: row.scrobble.trackName,
		artist: row.scrobble.artistName,
		album: row.scrobble.albumName,
		album_artist: row.scrobble.albumArtist ?? null,
		duration_ms: row.scrobble.durationMs ?? null,
		cover_url: row.releaseCoverUrl ?? null,
		listened_at: row.scrobble.listenedAt.toISOString(),
		updated_at: row.scrobble.updatedAt ? row.scrobble.updatedAt.toISOString() : null,
		source: row.scrobble.source,
		media_player: row.scrobble.mediaPlayer ?? null,
		visibility: vis,
		recording_mbid: row.scrobble.recordingMbid ?? null,
		release_mbid: row.releaseMbid ?? null,
		track_mbid: row.scrobble.trackMbId ?? null,
		artist_mbids: parseArtistMbidsJson(row.scrobble.artistMbidsJson),
		isrc: row.scrobble.isrc ?? null,
		origin_url: row.scrobble.originUrl ?? null,
		ap_activity_uri: row.scrobble.apActivityUri ?? null,
		atproto_uri: row.scrobble.atprotoUri ?? null,
		permalink_url: permalinkUrl,
		actor: {
			id: row.actorId,
			handle: row.actorHandle,
			username,
			display_name: row.actorDisplayName || row.actorHandle,
			avatar_url: row.actorAvatarUrl,
			uri: row.actorUri,
			is_local: row.isLocal,
			instance_domain: row.instanceDomain ?? null
		},
		loved_by_viewer: lovedByViewer
	};
}

export async function resolveListenByActorAndRkey(
	rawActor: string,
	rawRkey: string,
	options?: {
		viewerActorId?: string | null;
		origin?: string;
	}
): Promise<{
	listen: SingleListenDetailDto;
	localUsername: string | null;
} | null> {
	const actorParam = safeDecodeParam(rawActor);
	const rkey = safeDecodeParam(rawRkey);
	if (!actorParam || !rkey) return null;

	let actorId: string | null = null;
	let localUsername: string | null = null;
	let did: string | null = null;

	const resolvedPublic = await resolvePublicActor(actorParam);
	if (resolvedPublic) {
		actorId = resolvedPublic.actor.id;
		localUsername = resolvedPublic.username;
		if (resolvedPublic.actor.uri.startsWith('at://')) {
			did = resolvedPublic.actor.uri.slice('at://'.length).split('/')[0] || null;
		}
	} else if (actorParam.startsWith('did:')) {
		did = actorParam;
		const [atActor] = await db
			.select({ id: actors.id, isLocal: actors.isLocal, uri: actors.uri })
			.from(actors)
			.where(eq(actors.uri, `at://${did}`))
			.limit(1);
		if (atActor) {
			actorId = atActor.id;
		} else {
			const [mirrorRow] = await db
				.select({ actorId: mirrors.actorId, username: localAccounts.username })
				.from(mirrors)
				.leftJoin(localAccounts, eq(mirrors.actorId, localAccounts.actorId))
				.where(and(eq(mirrors.provider, 'atproto'), eq(mirrors.did, did)))
				.limit(1);
			if (mirrorRow) {
				actorId = mirrorRow.actorId;
				localUsername = mirrorRow.username ?? null;
			}
		}
	}

	if (!actorId) return null;

	const escapedRkey = escapeLikePattern(rkey);
	const atUriMatchers = [sql`${scrobbles.atprotoUri} LIKE ${`%/${escapedRkey}`} ESCAPE '\\'`];
	if (did) {
		atUriMatchers.unshift(
			eq(scrobbles.atprotoUri, `at://${did}/fm.teal.feed.play/${rkey}`),
			eq(scrobbles.atprotoUri, `at://${did}/fm.teal.alpha.feed.play/${rkey}`)
		);
	}

	const [matchedScrobble] = await db
		.select({ id: scrobbles.id })
		.from(scrobbles)
		.where(and(eq(scrobbles.actorId, actorId), or(eq(scrobbles.id, rkey), ...atUriMatchers)))
		.limit(1);

	if (!matchedScrobble) return null;

	const detail = await getSingleListenDetail(matchedScrobble.id, {
		viewerActorId: options?.viewerActorId,
		origin: options?.origin,
		expectedActorId: actorId
	});
	if (!detail) return null;

	return {
		listen: detail,
		localUsername: localUsername ?? detail.actor.username
	};
}

export interface GlobalListenItem {
	id: string;
	track: string;
	artist: string;
	album: string;
	cover_url: string | null;
	listened_at: string;
	source: string;
	permalink_url: string;
	actor: {
		handle: string;
		username: string | null;
		display_name: string;
		avatar_url: string | null;
		uri: string;
		is_local: boolean;
	};
}

export interface GlobalListensPage {
	items: GlobalListenItem[];
	pagination: {
		has_older: boolean;
		has_newer: boolean;
		older_cursor: number | null;
		newer_cursor: number | null;
		is_cursor_active: boolean;
	};
}

export async function getGlobalListensPage(options?: {
	limit?: number;
	maxTs?: number | null;
	minTs?: number | null;
	actor?: string | null;
	q?: string | null;
	origin?: string;
}): Promise<GlobalListensPage> {
	const limit = clampLimit(options?.limit, 1, 50, 25);
	const maxTs =
		typeof options?.maxTs === 'number' && Number.isFinite(options.maxTs) && options.maxTs > 0
			? Math.floor(options.maxTs)
			: null;
	const minTs =
		typeof options?.minTs === 'number' && Number.isFinite(options.minTs) && options.minTs > 0
			? Math.floor(options.minTs)
			: null;
	const rawActor = typeof options?.actor === 'string' ? options.actor.trim().slice(0, 200) : '';
	const rawQuery = typeof options?.q === 'string' ? options.q.trim().slice(0, 100) : '';
	const origin = getPublicOrigin(options?.origin);

	const baseConditions = [eq(scrobbles.visibility, 'public')];

	if (rawActor) {
		const resolvedActor = await resolvePublicActor(rawActor);
		if (!resolvedActor) {
			return {
				items: [],
				pagination: {
					has_older: false,
					has_newer: false,
					older_cursor: null,
					newer_cursor: null,
					is_cursor_active: maxTs !== null || minTs !== null
				}
			};
		}
		baseConditions.push(eq(scrobbles.actorId, resolvedActor.actor.id));
	}

	if (rawQuery) {
		const likePattern = `%${escapeLikePattern(rawQuery.toLowerCase())}%`;
		const textMatchers = [
			sql`lower(${scrobbles.artistName}) LIKE ${likePattern} ESCAPE '\\'`,
			sql`lower(${scrobbles.trackName}) LIKE ${likePattern} ESCAPE '\\'`,
			sql`lower(${scrobbles.albumName}) LIKE ${likePattern} ESCAPE '\\'`
		];
		if (!/[%_\\]/.test(rawQuery)) {
			const normQ = normalizeKeyPart(rawQuery);
			if (normQ) {
				textMatchers.unshift(eq(scrobbles.normalizedArtistKey, normQ));
			}
		}
		const clause = or(...textMatchers);
		if (clause) baseConditions.push(clause);
	}

	const filterClause = and(...baseConditions);
	const pageConditions = [...baseConditions];
	if (maxTs !== null) {
		pageConditions.push(lte(scrobbles.listenedAt, new Date(maxTs * 1000 - 1)));
	}
	if (minTs !== null) {
		pageConditions.push(gte(scrobbles.listenedAt, new Date((minTs + 1) * 1000)));
	}

	const isForwardFromMinTs = minTs !== null && maxTs === null;

	const [rawRows, bounds] = await Promise.all([
		db
			.select({
				id: scrobbles.id,
				trackName: scrobbles.trackName,
				artistName: scrobbles.artistName,
				albumName: scrobbles.albumName,
				listenedAt: scrobbles.listenedAt,
				source: scrobbles.source,
				atprotoUri: scrobbles.atprotoUri,
				releaseId: scrobbles.releaseId,
				coverUrl: releases.coverUrl,
				actorHandle: actors.handle,
				username: localAccounts.username,
				displayName: actors.displayName,
				avatarUrl: actors.avatarUrl,
				actorUri: actors.uri,
				isLocal: actors.isLocal
			})
			.from(scrobbles)
			.innerJoin(actors, eq(scrobbles.actorId, actors.id))
			.leftJoin(localAccounts, eq(actors.id, localAccounts.actorId))
			.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
			.where(and(...pageConditions))
			.orderBy(
				isForwardFromMinTs ? asc(scrobbles.listenedAt) : desc(scrobbles.listenedAt),
				isForwardFromMinTs ? asc(scrobbles.id) : desc(scrobbles.id)
			)
			.limit(limit),
		db
			.select({
				latest: sql<number | null>`max(${scrobbles.listenedAt})`,
				oldest: sql<number | null>`min(${scrobbles.listenedAt})`
			})
			.from(scrobbles)
			.where(filterClause)
			.then((r) => r[0] ?? { latest: null, oldest: null })
	]);

	const orderedRows = isForwardFromMinTs ? [...rawRows].reverse() : rawRows;

	const missingIds = orderedRows.filter((r) => r.releaseId && !r.coverUrl).map((r) => r.releaseId!);
	if (missingIds.length > 0) {
		queueMissingArtworkLookups(missingIds, 5);
	}

	const items: GlobalListenItem[] = orderedRows.map((row) => {
		const username = row.username ?? extractLocalUsernameFromUri(row.actorUri, row.isLocal);
		return {
			id: row.id,
			track: row.trackName,
			artist: row.artistName,
			album: row.albumName,
			cover_url: row.coverUrl ?? null,
			listened_at: row.listenedAt.toISOString(),
			source: row.source,
			permalink_url: buildListenUrlForRow(origin, {
				id: row.id,
				username,
				actorHandle: row.actorHandle,
				actorUri: row.actorUri,
				isLocal: row.isLocal,
				atprotoUri: row.atprotoUri
			}),
			actor: {
				handle: row.actorHandle,
				username,
				display_name: row.displayName || row.actorHandle,
				avatar_url: row.avatarUrl,
				uri: row.actorUri,
				is_local: row.isLocal
			}
		};
	});

	const latestMs = bounds.latest !== null ? Number(bounds.latest) : null;
	const oldestMs = bounds.oldest !== null ? Number(bounds.oldest) : null;
	const newestOnPageSec =
		orderedRows.length > 0 ? Math.floor(orderedRows[0].listenedAt.getTime() / 1000) : null;
	const oldestOnPageSec =
		orderedRows.length > 0
			? Math.floor(orderedRows[orderedRows.length - 1].listenedAt.getTime() / 1000)
			: null;

	const hasOlder =
		oldestOnPageSec !== null && oldestMs !== null && oldestMs < oldestOnPageSec * 1000;
	const hasNewer =
		newestOnPageSec !== null && latestMs !== null && latestMs >= (newestOnPageSec + 1) * 1000;

	return {
		items,
		pagination: {
			has_older: hasOlder,
			has_newer: hasNewer,
			older_cursor: hasOlder ? oldestOnPageSec : null,
			newer_cursor: hasNewer ? newestOnPageSec : null,
			is_cursor_active: maxTs !== null || minTs !== null
		}
	};
}

export interface GlobalLeaderboardResponse {
	period: LeaderboardPeriod;
	from_ts: number | null;
	to_ts: number;
	summary: {
		total_listens: number;
		total_listeners: number;
	};
	top_listeners: EntityListenerItem[];
	top_artists: Array<{ artist: string; plays: number; url: string }>;
	top_albums: Array<{
		release_id: string;
		album: string;
		artist: string;
		cover_url: string | null;
		plays: number;
		url: string;
	}>;
	top_tracks: Array<{
		track: string;
		artist: string;
		normalized_track_key: string;
		plays: number;
		url: string;
	}>;
}

export async function getGlobalLeaderboard(options?: {
	period?: string | null;
	limit?: number;
}): Promise<GlobalLeaderboardResponse> {
	const period = parseLeaderboardPeriod(options?.period);
	const limit = clampLimit(options?.limit, 1, 25, 10);
	const now = new Date();
	const since = getLeaderboardPeriodSince(period, now);
	const periodClause = since
		? and(eq(scrobbles.visibility, 'public'), gte(scrobbles.listenedAt, since))
		: eq(scrobbles.visibility, 'public');

	const [summaryRow, topListeners, topArtists, topAlbums, topTracks] = await Promise.all([
		db
			.select({
				totalListens: sql<number>`count(*)`,
				totalListeners: sql<number>`count(distinct ${scrobbles.actorId})`
			})
			.from(scrobbles)
			.where(periodClause)
			.then((r) => r[0]),
		db
			.select({
				handle: actors.handle,
				username: localAccounts.username,
				displayName: actors.displayName,
				avatarUrl: actors.avatarUrl,
				uri: actors.uri,
				isLocal: actors.isLocal,
				plays: sql<number>`count(*)`.as('plays')
			})
			.from(scrobbles)
			.innerJoin(actors, eq(scrobbles.actorId, actors.id))
			.leftJoin(localAccounts, eq(actors.id, localAccounts.actorId))
			.where(periodClause)
			.groupBy(actors.id)
			.orderBy(desc(sql`count(*)`), asc(actors.handle))
			.limit(limit),
		db
			.select({
				artistName: scrobbles.artistName,
				plays: sql<number>`count(*)`.as('plays')
			})
			.from(scrobbles)
			.where(periodClause)
			.groupBy(scrobbles.artistName)
			.orderBy(desc(sql`count(*)`), asc(scrobbles.artistName))
			.limit(limit),
		db
			.select({
				releaseId: releases.id,
				albumName: releases.albumName,
				artistName: releases.artistName,
				coverUrl: releases.coverUrl,
				plays: sql<number>`count(*)`.as('plays')
			})
			.from(scrobbles)
			.innerJoin(releases, eq(scrobbles.releaseId, releases.id))
			.where(and(periodClause, sql`trim(${releases.albumName}) != ''`))
			.groupBy(releases.id)
			.orderBy(desc(sql`count(*)`), asc(releases.albumName))
			.limit(limit),
		db
			.select({
				trackName: scrobbles.trackName,
				artistName: scrobbles.artistName,
				normalizedTrackKey: scrobbles.normalizedTrackKey,
				plays: sql<number>`count(*)`.as('plays')
			})
			.from(scrobbles)
			.where(periodClause)
			.groupBy(scrobbles.normalizedTrackKey)
			.orderBy(desc(sql`count(*)`), asc(scrobbles.trackName))
			.limit(limit)
	]);

	return {
		period,
		from_ts: since ? Math.floor(since.getTime() / 1000) : null,
		to_ts: Math.floor(now.getTime() / 1000),
		summary: {
			total_listens: Number(summaryRow?.totalListens ?? 0),
			total_listeners: Number(summaryRow?.totalListeners ?? 0)
		},
		top_listeners: topListeners.map((l) => ({
			handle: l.handle,
			username: l.username ?? extractLocalUsernameFromUri(l.uri, l.isLocal),
			display_name: l.displayName || l.handle,
			avatar_url: l.avatarUrl,
			plays: Number(l.plays)
		})),
		top_artists: topArtists.map((a) => ({
			artist: a.artistName,
			plays: Number(a.plays),
			url: artistHref(a.artistName)
		})),
		top_albums: topAlbums.map((a) => ({
			release_id: a.releaseId,
			album: a.albumName,
			artist: a.artistName,
			cover_url: a.coverUrl ?? null,
			plays: Number(a.plays),
			url: albumHref(a.artistName, a.albumName)
		})),
		top_tracks: topTracks.map((t) => ({
			track: t.trackName,
			artist: t.artistName,
			normalized_track_key: t.normalizedTrackKey,
			plays: Number(t.plays),
			url: trackHref(t.artistName, t.trackName)
		}))
	};
}

export type SearchType = 'all' | 'actors' | 'artists' | 'albums' | 'tracks' | 'tags';
export type SearchScope = 'global' | 'me';

export interface SearchActorResult {
	username: string | null;
	handle: string;
	display_name: string;
	avatar_url: string | null;
	url: string;
}

export interface SearchArtistResult {
	artist: string;
	plays: number;
	url: string;
}

export interface SearchAlbumResult {
	artist: string;
	album: string;
	release_id: string;
	cover_url: string | null;
	plays: number;
	url: string;
}

export interface SearchTrackResult {
	artist: string;
	track: string;
	album: string;
	plays: number;
	url: string;
}

export interface SearchTagResult {
	tag: string;
	count: number;
	url: string;
}

export interface SearchResultsDto {
	query: string;
	scope: SearchScope;
	actors: SearchActorResult[];
	artists: SearchArtistResult[];
	albums: SearchAlbumResult[];
	tracks: SearchTrackResult[];
	tags: SearchTagResult[];
}

export async function searchAll(options: {
	query: string;
	type?: SearchType;
	scope?: SearchScope;
	limit?: number;
	viewerActorId?: string | null;
}): Promise<SearchResultsDto> {
	const query = options.query.trim().slice(0, 100);
	const scope: SearchScope = options.scope === 'me' ? 'me' : 'global';
	const type: SearchType = options.type ?? 'all';
	const limit = clampLimit(options.limit, 1, 25, 8);

	if (!query) {
		return { query: '', scope, actors: [], artists: [], albums: [], tracks: [], tags: [] };
	}

	if (scope === 'me' && !options.viewerActorId) {
		throw new Error('Authentication required for personal library search');
	}

	const likePattern = `%${escapeLikePattern(query.toLowerCase())}%`;
	const hasWildcardChars = /[%_\\]/.test(query);
	const normQuery = hasWildcardChars ? '' : normalizeKeyPart(query);
	const normPattern = normQuery ? `%${escapeLikePattern(normQuery)}%` : null;

	const scrobbleScopeFilter =
		scope === 'me' && options.viewerActorId
			? eq(scrobbles.actorId, options.viewerActorId)
			: inArray(scrobbles.visibility, VISIBLE_ENTITY_SCOPES);

	const wantActors = scope === 'global' && (type === 'all' || type === 'actors');
	const wantArtists = type === 'all' || type === 'artists';
	const wantAlbums = type === 'all' || type === 'albums';
	const wantTracks = type === 'all' || type === 'tracks';
	const wantTags = type === 'all' || type === 'tags';

	const [actorRows, artistRows, albumRows, trackRows, tagRows] = await Promise.all([
		wantActors
			? db
					.select({
						username: localAccounts.username,
						handle: actors.handle,
						displayName: actors.displayName,
						avatarUrl: actors.avatarUrl,
						uri: actors.uri,
						isLocal: actors.isLocal
					})
					.from(actors)
					.leftJoin(localAccounts, eq(actors.id, localAccounts.actorId))
					.where(
						and(
							or(
								sql`lower(${actors.handle}) LIKE ${likePattern} ESCAPE '\\'`,
								sql`lower(${actors.displayName}) LIKE ${likePattern} ESCAPE '\\'`,
								sql`lower(coalesce(${localAccounts.username}, '')) LIKE ${likePattern} ESCAPE '\\'`
							),
							ne(sql`coalesce(${localAccounts.username}, '')`, INSTANCE_ACTOR_IDENTIFIER),
							sql`lower(${actors.uri}) NOT LIKE ${`%/users/${escapeLikePattern(INSTANCE_ACTOR_IDENTIFIER)}`} ESCAPE '\\'`
						)
					)
					.orderBy(desc(actors.isLocal), asc(actors.handle))
					.limit(limit)
			: Promise.resolve([]),
		wantArtists
			? db
					.select({
						artistName: scrobbles.artistName,
						normalizedArtistKey: scrobbles.normalizedArtistKey,
						plays: sql<number>`count(*)`.as('plays')
					})
					.from(scrobbles)
					.where(
						and(
							scrobbleScopeFilter,
							sql`trim(${scrobbles.artistName}) != ''`,
							or(
								sql`lower(${scrobbles.artistName}) LIKE ${likePattern} ESCAPE '\\'`,
								...(normPattern
									? [sql`${scrobbles.normalizedArtistKey} LIKE ${normPattern} ESCAPE '\\'`]
									: [])
							)
						)
					)
					.groupBy(scrobbles.normalizedArtistKey)
					.orderBy(desc(sql`count(*)`), asc(scrobbles.artistName))
					.limit(limit)
			: Promise.resolve([]),
		wantAlbums
			? db
					.select({
						releaseId: releases.id,
						artistName: releases.artistName,
						albumName: releases.albumName,
						coverUrl: releases.coverUrl,
						plays: sql<number>`count(*)`.as('plays')
					})
					.from(scrobbles)
					.innerJoin(releases, eq(scrobbles.releaseId, releases.id))
					.where(
						and(
							scrobbleScopeFilter,
							isNotNull(scrobbles.releaseId),
							sql`trim(${releases.albumName}) != ''`,
							or(
								sql`lower(${releases.albumName}) LIKE ${likePattern} ESCAPE '\\'`,
								sql`lower(${releases.artistName}) LIKE ${likePattern} ESCAPE '\\'`,
								...(normPattern
									? [sql`${releases.normalizedKey} LIKE ${normPattern} ESCAPE '\\'`]
									: [])
							)
						)
					)
					.groupBy(releases.id)
					.orderBy(desc(sql`count(*)`), asc(releases.albumName))
					.limit(limit)
			: Promise.resolve([]),
		wantTracks
			? db
					.select({
						trackName: scrobbles.trackName,
						artistName: scrobbles.artistName,
						albumName: scrobbles.albumName,
						normalizedTrackKey: scrobbles.normalizedTrackKey,
						plays: sql<number>`count(*)`.as('plays')
					})
					.from(scrobbles)
					.where(
						and(
							scrobbleScopeFilter,
							or(
								sql`lower(${scrobbles.trackName}) LIKE ${likePattern} ESCAPE '\\'`,
								sql`lower(${scrobbles.artistName}) LIKE ${likePattern} ESCAPE '\\'`,
								...(normPattern
									? [sql`${scrobbles.normalizedTrackKey} LIKE ${normPattern} ESCAPE '\\'`]
									: [])
							)
						)
					)
					.groupBy(scrobbles.normalizedTrackKey)
					.orderBy(desc(sql`count(*)`), asc(scrobbles.trackName))
					.limit(limit)
			: Promise.resolve([]),
		wantTags
			? searchTags({
					query,
					scope,
					viewerActorId: options.viewerActorId ?? null,
					limit
				})
			: Promise.resolve([])
	]);

	return {
		query,
		scope,
		actors: actorRows.map((a) => {
			const username = a.username ?? extractLocalUsernameFromUri(a.uri, a.isLocal);
			const atParts = a.uri.startsWith('at://') ? a.uri.slice('at://'.length).split('/')[0] : null;
			return {
				username,
				handle: a.handle,
				display_name: a.displayName || a.handle,
				avatar_url: a.avatarUrl,
				url: username
					? `/users/${encodeURIComponent(username)}`
					: atParts
						? `/search?q=${encodeURIComponent(a.handle)}`
						: `/search?q=${encodeURIComponent(a.handle)}`
			};
		}),
		artists: artistRows.map((a) => ({
			artist: a.artistName,
			plays: Number(a.plays),
			url: artistHref(a.artistName)
		})),
		albums: albumRows.map((a) => ({
			artist: a.artistName,
			album: a.albumName,
			release_id: a.releaseId,
			cover_url: a.coverUrl ?? null,
			plays: Number(a.plays),
			url: albumHref(a.artistName, a.albumName)
		})),
		tracks: trackRows.map((t) => ({
			artist: t.artistName,
			track: t.trackName,
			album: t.albumName,
			plays: Number(t.plays),
			url: trackHref(t.artistName, t.trackName)
		})),
		tags: tagRows
	};
}

export { parseAtProtoRkeySafe };

function parseAtProtoRkeySafe(uri: string | null | undefined) {
	return extractAtProtoRkey(uri);
}
