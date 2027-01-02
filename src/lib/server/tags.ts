import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from './db';
import { localAccounts, releases, scrobbles, userTags } from './db/schema';
import { normalizeAlbumKey, normalizeKeyPart, normalizeTrackKey } from './metadata';
import type { ScrobbleVisibility } from './scrobble';
import {
	albumHref,
	artistHref,
	normalizeTagName,
	tagHref,
	trackHref,
	userTagHref
} from '#lib/entity-urls';

export { normalizeTagName };

export type TagEntityType = 'artist' | 'album' | 'track';

export const MAX_TAG_LENGTH = 48;
export const MAX_TAGS_PER_REQUEST = 10;
export const MAX_TAGS_PER_ENTITY = 20;

export interface TagCloudItem {
	tag: string;
	normalized_tag: string;
	count: number;
	weight: number;
	entity_types?: TagEntityType[];
}

export interface TaggedEntityItem {
	entity_type: TagEntityType;
	artist: string;
	name: string;
	cover_url: string | null;
	tag_count: number;
	url: string;
}

export function cleanTagDisplay(raw: string): string | null {
	let stripped = '';
	for (let i = 0; i < raw.length; i += 1) {
		const code = raw.charCodeAt(i);
		if (code < 0x20 || code === 0x7f) continue;
		stripped += raw[i];
	}
	const cleaned = stripped.replace(/\s+/g, ' ').trim();
	if (!cleaned || cleaned.length > MAX_TAG_LENGTH) return null;
	if (!normalizeTagName(cleaned)) return null;
	return cleaned;
}

export function parseTagEntityType(raw: string | null | undefined): TagEntityType | null {
	if (raw === 'artist' || raw === 'album' || raw === 'track') return raw;
	return null;
}

export function parseTagVisibility(raw: unknown): ScrobbleVisibility | null {
	if (raw === 'public' || raw === 'unlisted' || raw === 'followers') return raw;
	return null;
}

export function buildEntityTagKey(params: {
	entityType: TagEntityType;
	artist: string;
	album?: string | null;
	track?: string | null;
}): { normalizedKey: string; artistName: string; entityName: string } | null {
	const artist = params.artist.trim().slice(0, 300);
	if (!artist) return null;

	if (params.entityType === 'artist') {
		const key = normalizeKeyPart(artist);
		if (!key) return null;
		return { normalizedKey: key, artistName: artist, entityName: artist };
	}

	if (params.entityType === 'album') {
		const album = (params.album ?? '').trim().slice(0, 300);
		if (!album) return null;
		const key = normalizeAlbumKey(artist, album);
		if (!key) return null;
		return { normalizedKey: key, artistName: artist, entityName: album };
	}

	const track = (params.track ?? '').trim().slice(0, 300);
	if (!track) return null;
	const key = normalizeTrackKey(artist, track);
	if (!key) return null;
	return { normalizedKey: key, artistName: artist, entityName: track };
}

export class TagValidationError extends Error {
	readonly status: number;

	constructor(message: string, status = 400) {
		super(message);
		this.name = 'TagValidationError';
		this.status = status;
	}
}

export function getActorEntityTags(params: {
	actorId: string;
	entityType: TagEntityType;
	artist: string;
	album?: string | null;
	track?: string | null;
}): { tags: string[]; visibility: ScrobbleVisibility } {
	const entity = buildEntityTagKey(params);
	if (!entity) {
		throw new TagValidationError('Invalid entity parameters.', 400);
	}

	const rows = db
		.select({ tag: userTags.tag, visibility: userTags.visibility })
		.from(userTags)
		.where(
			and(
				eq(userTags.actorId, params.actorId),
				eq(userTags.entityType, params.entityType),
				eq(userTags.normalizedEntityKey, entity.normalizedKey)
			)
		)
		.orderBy(asc(userTags.tag))
		.all();

	const firstVis = parseTagVisibility(rows[0]?.visibility) ?? 'public';
	return {
		tags: rows.map((r) => r.tag),
		visibility: firstVis
	};
}

export function addActorEntityTags(params: {
	actorId: string;
	entityType: TagEntityType;
	artist: string;
	album?: string | null;
	track?: string | null;
	tags: string[];
	visibility?: ScrobbleVisibility;
}): string[] {
	const entity = buildEntityTagKey(params);
	if (!entity) {
		throw new TagValidationError('Valid entity artist and name are required.', 400);
	}

	if (!Array.isArray(params.tags) || params.tags.length === 0) {
		throw new TagValidationError('At least one tag is required.', 400);
	}
	if (params.tags.length > MAX_TAGS_PER_REQUEST) {
		throw new TagValidationError(`You can add at most ${MAX_TAGS_PER_REQUEST} tags at once.`, 400);
	}

	const visibility: ScrobbleVisibility = params.visibility ?? 'public';
	const cleanedMap = new Map<string, string>();
	for (const raw of params.tags) {
		if (typeof raw !== 'string') {
			throw new TagValidationError('Tags must be strings.', 400);
		}
		const display = cleanTagDisplay(raw);
		if (!display) {
			throw new TagValidationError(
				`Each tag must be 1 to ${MAX_TAG_LENGTH} non-empty characters.`,
				400
			);
		}
		const norm = normalizeTagName(display);
		if (!cleanedMap.has(norm)) {
			cleanedMap.set(norm, display);
		}
	}

	return db.transaction(
		(tx) => {
			const existing = tx
				.select({
					id: userTags.id,
					normalizedTag: userTags.normalizedTag
				})
				.from(userTags)
				.where(
					and(
						eq(userTags.actorId, params.actorId),
						eq(userTags.entityType, params.entityType),
						eq(userTags.normalizedEntityKey, entity.normalizedKey)
					)
				)
				.all();

			const existingSet = new Set(existing.map((r) => r.normalizedTag));
			let netNewCount = 0;
			for (const norm of cleanedMap.keys()) {
				if (!existingSet.has(norm)) netNewCount += 1;
			}

			if (existing.length + netNewCount > MAX_TAGS_PER_ENTITY) {
				throw new TagValidationError(
					`Up to ${MAX_TAGS_PER_ENTITY} tags per item are allowed.`,
					422
				);
			}

			for (const [norm, display] of cleanedMap.entries()) {
				if (existingSet.has(norm)) {
					tx.update(userTags)
						.set({ visibility })
						.where(
							and(
								eq(userTags.actorId, params.actorId),
								eq(userTags.entityType, params.entityType),
								eq(userTags.normalizedEntityKey, entity.normalizedKey),
								eq(userTags.normalizedTag, norm)
							)
						)
						.run();
				} else {
					tx.insert(userTags)
						.values({
							actorId: params.actorId,
							entityType: params.entityType,
							normalizedEntityKey: entity.normalizedKey,
							entityArtistName: entity.artistName,
							entityName: entity.entityName,
							tag: display,
							normalizedTag: norm,
							visibility
						})
						.run();
				}
			}

			return tx
				.select({ tag: userTags.tag })
				.from(userTags)
				.where(
					and(
						eq(userTags.actorId, params.actorId),
						eq(userTags.entityType, params.entityType),
						eq(userTags.normalizedEntityKey, entity.normalizedKey)
					)
				)
				.orderBy(asc(userTags.tag))
				.all()
				.map((r) => r.tag);
		},
		{ behavior: 'immediate' }
	);
}

export function removeActorEntityTag(params: {
	actorId: string;
	entityType: TagEntityType;
	artist: string;
	album?: string | null;
	track?: string | null;
	tag: string;
}): string[] {
	const entity = buildEntityTagKey(params);
	if (!entity) {
		throw new TagValidationError('Valid entity artist and name are required.', 400);
	}
	const norm = normalizeTagName(params.tag);
	if (!norm) {
		throw new TagValidationError('Tag name is required.', 400);
	}

	return db.transaction(
		(tx) => {
			tx.delete(userTags)
				.where(
					and(
						eq(userTags.actorId, params.actorId),
						eq(userTags.entityType, params.entityType),
						eq(userTags.normalizedEntityKey, entity.normalizedKey),
						eq(userTags.normalizedTag, norm)
					)
				)
				.run();

			return tx
				.select({ tag: userTags.tag })
				.from(userTags)
				.where(
					and(
						eq(userTags.actorId, params.actorId),
						eq(userTags.entityType, params.entityType),
						eq(userTags.normalizedEntityKey, entity.normalizedKey)
					)
				)
				.orderBy(asc(userTags.tag))
				.all()
				.map((r) => r.tag);
		},
		{ behavior: 'immediate' }
	);
}

export async function getEntityPersonalTags(params: {
	entityType: TagEntityType;
	normalizedEntityKey: string;
	viewerActorId?: string | null;
}): Promise<{
	userTags: Array<{ tag: string; count: number }>;
	viewerTags: string[] | null;
	viewerVisibility: ScrobbleVisibility | null;
}> {
	// PC-3: Direct entity views show public + unlisted personal tags (never followers-only to non-followers)
	const [communityRows, viewerRows] = await Promise.all([
		db
			.select({
				normalizedTag: userTags.normalizedTag,
				tag: sql<string>`min(${userTags.tag})`.as('tag'),
				count: sql<number>`count(*)`.as('cnt')
			})
			.from(userTags)
			.where(
				and(
					eq(userTags.entityType, params.entityType),
					eq(userTags.normalizedEntityKey, params.normalizedEntityKey),
					inArray(userTags.visibility, ['public', 'unlisted'])
				)
			)
			.groupBy(userTags.normalizedTag)
			.orderBy(desc(sql`count(*)`), asc(sql`min(${userTags.tag})`))
			.limit(20),
		params.viewerActorId
			? db
					.select({ tag: userTags.tag, visibility: userTags.visibility })
					.from(userTags)
					.where(
						and(
							eq(userTags.actorId, params.viewerActorId),
							eq(userTags.entityType, params.entityType),
							eq(userTags.normalizedEntityKey, params.normalizedEntityKey)
						)
					)
					.orderBy(asc(userTags.tag))
			: Promise.resolve(null)
	]);

	return {
		userTags: communityRows.map((r) => ({ tag: r.tag, count: Number(r.count) })),
		viewerTags: viewerRows ? viewerRows.map((r) => r.tag) : null,
		viewerVisibility: viewerRows
			? (parseTagVisibility(viewerRows[0]?.visibility) ?? 'public')
			: null
	};
}

export async function getActorTagCloud(
	actorId: string,
	options?: {
		includeFollowersOnly?: boolean;
		limit?: number;
		includeAllVisibilitiesForOwner?: boolean;
	}
): Promise<{ totalTags: number; tags: TagCloudItem[] }> {
	const limit = Math.min(200, Math.max(1, Math.floor(options?.limit ?? 50)));
	// PC-3: Profile views include public + unlisted, plus followers only for owner or accepted follower
	const allowedVisibilities: ScrobbleVisibility[] =
		options?.includeFollowersOnly || options?.includeAllVisibilitiesForOwner
			? ['public', 'unlisted', 'followers']
			: ['public', 'unlisted'];

	const rows = await db
		.select({
			normalizedTag: userTags.normalizedTag,
			tag: sql<string>`min(${userTags.tag})`.as('tag'),
			count: sql<number>`count(*)`.as('cnt'),
			typesRaw: sql<string>`group_concat(distinct ${userTags.entityType})`.as('types_raw')
		})
		.from(userTags)
		.where(and(eq(userTags.actorId, actorId), inArray(userTags.visibility, allowedVisibilities)))
		.groupBy(userTags.normalizedTag)
		.orderBy(desc(sql`count(*)`), asc(sql`min(${userTags.tag})`))
		.limit(limit);

	const totalTags = rows.reduce((sum, r) => sum + Number(r.count), 0);
	const maxCount = rows.reduce((m, r) => Math.max(m, Number(r.count)), 0);

	// Sort alphabetically for predictable scanning (DIRECTION-parity §4.8)
	const tags: TagCloudItem[] = rows
		.map((r) => {
			const count = Number(r.count);
			const entityTypes = (r.typesRaw || '')
				.split(',')
				.map((t) => parseTagEntityType(t.trim()))
				.filter((t): t is TagEntityType => t !== null);
			return {
				tag: r.tag,
				normalized_tag: r.normalizedTag,
				count,
				weight: maxCount > 0 ? Number((count / maxCount).toFixed(3)) : 0,
				entity_types: entityTypes
			};
		})
		.sort((a, b) => a.tag.localeCompare(b.tag, undefined, { sensitivity: 'base' }));

	return { totalTags, tags };
}

export async function getGlobalTagCloud(options?: {
	limit?: number;
	query?: string | null;
}): Promise<{ totalTags: number; tags: TagCloudItem[] }> {
	const limit = Math.min(200, Math.max(1, Math.floor(options?.limit ?? 100)));
	const q = typeof options?.query === 'string' ? options.query.trim().toLowerCase() : '';

	// PC-3: Global tag clouds & counts are STRICTLY public
	const baseWhere = [eq(userTags.visibility, 'public')];
	if (q) {
		const escaped = q.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
		baseWhere.push(
			sql`(lower(${userTags.tag}) LIKE ${`%${escaped}%`} ESCAPE '\\' OR ${userTags.normalizedTag} LIKE ${`%${escaped}%`} ESCAPE '\\')`
		);
	}

	const rows = await db
		.select({
			normalizedTag: userTags.normalizedTag,
			tag: sql<string>`min(${userTags.tag})`.as('tag'),
			count: sql<number>`count(*)`.as('cnt')
		})
		.from(userTags)
		.where(and(...baseWhere))
		.groupBy(userTags.normalizedTag)
		.orderBy(desc(sql`count(*)`), asc(sql`min(${userTags.tag})`))
		.limit(limit);

	const totalTags = rows.reduce((sum, r) => sum + Number(r.count), 0);
	const maxCount = rows.reduce((m, r) => Math.max(m, Number(r.count)), 0);

	const tags: TagCloudItem[] = rows
		.map((r) => {
			const count = Number(r.count);
			return {
				tag: r.tag,
				normalized_tag: r.normalizedTag,
				count,
				weight: maxCount > 0 ? Number((count / maxCount).toFixed(3)) : 0
			};
		})
		.sort((a, b) => a.tag.localeCompare(b.tag, undefined, { sensitivity: 'base' }));

	return { totalTags, tags };
}

export async function getTagDetail(
	rawTag: string,
	options?: {
		entityType?: TagEntityType | 'all';
		limit?: number;
		offset?: number;
	}
): Promise<{
	tag: string;
	normalized_tag: string;
	total_count: number;
	items: TaggedEntityItem[];
}> {
	let decoded: string;
	try {
		decoded = decodeURIComponent(rawTag);
	} catch {
		decoded = rawTag;
	}
	const normTag = normalizeTagName(decoded);
	const limit = Math.min(100, Math.max(1, Math.floor(options?.limit ?? 25)));
	const offset = Math.max(0, Math.floor(options?.offset ?? 0));
	const filterType =
		options?.entityType && options.entityType !== 'all' ? options.entityType : null;

	if (!normTag) {
		return { tag: '', normalized_tag: '', total_count: 0, items: [] };
	}

	// PC-3: Global /api/v1/tags/[tag] and /tag/[tag] strictly restrict to public tags
	const conditions = [eq(userTags.normalizedTag, normTag), eq(userTags.visibility, 'public')];
	if (filterType) {
		conditions.push(eq(userTags.entityType, filterType));
	}
	const whereClause = and(...conditions);

	const [groupedRows, totalRow] = await Promise.all([
		db
			.select({
				entityType: userTags.entityType,
				normalizedEntityKey: userTags.normalizedEntityKey,
				entityArtistName: sql<string>`min(${userTags.entityArtistName})`.as('artist_name'),
				entityName: sql<string>`min(${userTags.entityName})`.as('entity_name'),
				displayTag: sql<string>`min(${userTags.tag})`.as('display_tag'),
				tagCount: sql<number>`count(*)`.as('tag_count')
			})
			.from(userTags)
			.where(whereClause)
			.groupBy(userTags.entityType, userTags.normalizedEntityKey)
			.orderBy(desc(sql`count(*)`), asc(sql`min(${userTags.entityName})`))
			.limit(limit)
			.offset(offset),
		db
			.select({
				total: sql<number>`count(distinct ${userTags.entityType} || '::' || ${userTags.normalizedEntityKey})`
			})
			.from(userTags)
			.where(whereClause)
			.then((r) => Number(r[0]?.total ?? 0))
	]);

	// Look up album covers for album rows (and track release covers where available)
	const albumKeys = groupedRows
		.filter((r) => r.entityType === 'album')
		.map((r) => r.normalizedEntityKey);
	const coverByAlbumKey = new Map<string, string>();
	if (albumKeys.length > 0) {
		const rels = await db
			.select({ normalizedKey: releases.normalizedKey, coverUrl: releases.coverUrl })
			.from(releases)
			.where(inArray(releases.normalizedKey, albumKeys));
		for (const rel of rels) {
			if (rel.coverUrl) coverByAlbumKey.set(rel.normalizedKey, rel.coverUrl);
		}
	}

	const items: TaggedEntityItem[] = groupedRows.map((r) => {
		const entityType = parseTagEntityType(r.entityType) ?? 'artist';
		const url =
			entityType === 'artist'
				? artistHref(r.entityArtistName)
				: entityType === 'album'
					? albumHref(r.entityArtistName, r.entityName)
					: trackHref(r.entityArtistName, r.entityName);
		return {
			entity_type: entityType,
			artist: r.entityArtistName,
			name: r.entityName,
			cover_url:
				entityType === 'album' ? (coverByAlbumKey.get(r.normalizedEntityKey) ?? null) : null,
			tag_count: Number(r.tagCount),
			url
		};
	});

	return {
		tag: groupedRows[0]?.displayTag ?? decoded.trim(),
		normalized_tag: normTag,
		total_count: totalRow,
		items
	};
}

export async function getActorTaggedEntities(
	actorId: string,
	rawTag: string,
	includeFollowersOnly = false
): Promise<{
	tag: string;
	normalized_tag: string;
	items: TaggedEntityItem[];
}> {
	let decoded: string;
	try {
		decoded = decodeURIComponent(rawTag);
	} catch {
		decoded = rawTag;
	}
	const normTag = normalizeTagName(decoded);
	if (!normTag) {
		return { tag: '', normalized_tag: '', items: [] };
	}

	const allowedVisibilities: ScrobbleVisibility[] = includeFollowersOnly
		? ['public', 'unlisted', 'followers']
		: ['public', 'unlisted'];

	const rows = await db
		.select()
		.from(userTags)
		.where(
			and(
				eq(userTags.actorId, actorId),
				eq(userTags.normalizedTag, normTag),
				inArray(userTags.visibility, allowedVisibilities)
			)
		)
		.orderBy(asc(userTags.entityType), asc(userTags.entityName))
		.limit(200);

	const albumKeys = rows.filter((r) => r.entityType === 'album').map((r) => r.normalizedEntityKey);
	const coverByAlbumKey = new Map<string, string>();
	if (albumKeys.length > 0) {
		const rels = await db
			.select({ normalizedKey: releases.normalizedKey, coverUrl: releases.coverUrl })
			.from(releases)
			.where(inArray(releases.normalizedKey, albumKeys));
		for (const rel of rels) {
			if (rel.coverUrl) coverByAlbumKey.set(rel.normalizedKey, rel.coverUrl);
		}
	}

	const items: TaggedEntityItem[] = rows.map((r) => {
		const entityType = parseTagEntityType(r.entityType) ?? 'artist';
		const url =
			entityType === 'artist'
				? artistHref(r.entityArtistName)
				: entityType === 'album'
					? albumHref(r.entityArtistName, r.entityName)
					: trackHref(r.entityArtistName, r.entityName);
		return {
			entity_type: entityType,
			artist: r.entityArtistName,
			name: r.entityName,
			cover_url:
				entityType === 'album' ? (coverByAlbumKey.get(r.normalizedEntityKey) ?? null) : null,
			tag_count: 1,
			url
		};
	});

	return {
		tag: rows[0]?.tag ?? decoded.trim(),
		normalized_tag: normTag,
		items
	};
}

export async function searchTags(options: {
	query: string;
	scope: 'global' | 'me';
	viewerActorId?: string | null;
	limit?: number;
}): Promise<Array<{ tag: string; count: number; url: string }>> {
	const limit = Math.min(25, Math.max(1, Math.floor(options.limit ?? 8)));
	const q = options.query.trim().toLowerCase();
	if (!q) return [];
	const escaped = q.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
	const pattern = `%${escaped}%`;

	// PC-3: Global search strictly includes public tags only; scope=me includes all viewer tags
	const scopeClause =
		options.scope === 'me' && options.viewerActorId
			? eq(userTags.actorId, options.viewerActorId)
			: eq(userTags.visibility, 'public');

	let viewerUsername: string | null = null;
	if (options.scope === 'me' && options.viewerActorId) {
		const [account] = await db
			.select({ username: localAccounts.username })
			.from(localAccounts)
			.where(eq(localAccounts.actorId, options.viewerActorId))
			.limit(1);
		viewerUsername = account?.username ?? null;
	}

	const rows = await db
		.select({
			normalizedTag: userTags.normalizedTag,
			tag: sql<string>`min(${userTags.tag})`.as('tag'),
			count: sql<number>`count(*)`.as('cnt')
		})
		.from(userTags)
		.where(
			and(
				scopeClause,
				sql`(lower(${userTags.tag}) LIKE ${pattern} ESCAPE '\\' OR ${userTags.normalizedTag} LIKE ${pattern} ESCAPE '\\')`
			)
		)
		.groupBy(userTags.normalizedTag)
		.orderBy(desc(sql`count(*)`), asc(sql`min(${userTags.tag})`))
		.limit(limit);

	return rows.map((r) => ({
		tag: r.tag,
		count: Number(r.count),
		url:
			options.scope === 'me' && viewerUsername
				? userTagHref(viewerUsername, r.normalizedTag)
				: tagHref(r.normalizedTag)
	}));
}

export async function getActorRecentTopTags(
	actorId: string,
	options?: { includeFollowersOnly?: boolean; limit?: number }
): Promise<Array<{ tag: string; normalized_tag: string; count: number }>> {
	const limit = Math.min(25, Math.max(1, Math.floor(options?.limit ?? 10)));
	const allowedVisibilities: ScrobbleVisibility[] = options?.includeFollowersOnly
		? ['public', 'unlisted', 'followers']
		: ['public', 'unlisted'];

	const rows = await db
		.select({
			normalizedTag: userTags.normalizedTag,
			tag: sql<string>`min(${userTags.tag})`.as('tag'),
			count: sql<number>`count(*)`.as('cnt')
		})
		.from(userTags)
		.where(and(eq(userTags.actorId, actorId), inArray(userTags.visibility, allowedVisibilities)))
		.groupBy(userTags.normalizedTag)
		.orderBy(desc(sql`count(*)`), asc(sql`min(${userTags.tag})`))
		.limit(limit);

	// Keep unused scrobbles import clean by referencing? Actually remove unused scrobbles import if not needed.
	void scrobbles;
	return rows.map((r) => ({
		tag: r.tag,
		normalized_tag: r.normalizedTag,
		count: Number(r.count)
	}));
}
