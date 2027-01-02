import { and, asc, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { db } from './db';
import { actors, apFollows, localAccounts, releases, scrobbles } from './db/schema';
import {
	LFM_CORS_HEADERS,
	findAccountByLastFmSessionKey,
	lfmErrorResponse,
	lfmOkXml
} from './audioscrobbler';
import { getActorLikes, recordLbFeedback } from './listenbrainz';
import { getProfileChartPage } from './scrobble';
import { isAcceptedFollower } from './social';
import {
	addActorEntityTags,
	buildEntityTagKey,
	getActorTaggedEntities,
	getEntityPersonalTags,
	parseTagEntityType,
	removeActorEntityTag,
	type TagEntityType
} from './tags';
import type { StatsPeriod } from '#lib/stats-period';

function escapeXml(str: string): string {
	return (
		str
			// eslint-disable-next-line no-control-regex
			.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
			.replace(/&/g, '&amp;')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;')
			.replace(/"/g, '&quot;')
			.replace(/'/g, '&apos;')
	);
}

function lfmJson(data: unknown, status = 200): Response {
	return new Response(JSON.stringify(data), {
		status,
		headers: { ...LFM_CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' }
	});
}

const LFM_PERIOD_MAP: Record<string, StatsPeriod> = {
	overall: 'all',
	'7day': '7d',
	'1month': '30d',
	'3month': '90d',
	'6month': '180d',
	'12month': '1y'
};

function parseLfmPeriod(raw: string | null): StatsPeriod {
	if (!raw) return 'all';
	return LFM_PERIOD_MAP[raw.trim().toLowerCase()] ?? 'all';
}

function parsePositiveInt(raw: string | null, fallback: number, max = 200): number {
	const n = Number.parseInt(raw || '', 10);
	if (!Number.isFinite(n) || n < 1) return fallback;
	return Math.min(max, n);
}

async function resolveSessionActor(params: URLSearchParams) {
	const sk = params.get('sk') || '';
	if (!sk) return null;
	return findAccountByLastFmSessionKey(sk);
}

async function resolveLfmUser(params: URLSearchParams) {
	const userParam = (params.get('user') || '').trim().toLowerCase();
	const session = await resolveSessionActor(params);
	if (!userParam) return session;
	if (session && session.account.username.toLowerCase() === userParam) return session;
	const [row] = await db
		.select({ actor: actors, account: localAccounts })
		.from(localAccounts)
		.innerJoin(actors, eq(localAccounts.actorId, actors.id))
		.where(eq(localAccounts.username, userParam))
		.limit(1);
	return row ?? null;
}

function parseEntityTagParams(params: URLSearchParams): {
	entityType: TagEntityType;
	artist: string;
	album?: string | null;
	track?: string | null;
} | null {
	const artist = (params.get('artist') || '').trim();
	if (!artist) return null;
	const album = (params.get('album') || '').trim();
	const track = (params.get('track') || '').trim();
	if (track) return { entityType: 'track', artist, track, album: album || null };
	if (album) return { entityType: 'album', artist, album };
	return { entityType: 'artist', artist };
}

function paginate<T>(items: T[], page: number, limit: number) {
	const total = items.length;
	const totalPages = Math.max(1, Math.ceil(total / limit));
	const safePage = Math.min(page, totalPages);
	const start = (safePage - 1) * limit;
	return { slice: items.slice(start, start + limit), total, totalPages, page: safePage };
}

/**
 * Handles Wave 2 Audioscrobbler `/2.0/` parity methods. Returns null when the
 * method is not one of the extended set so the caller can fall through.
 */
export async function handleAudioscrobblerExtended(
	method: string,
	params: URLSearchParams,
	asJson: boolean
): Promise<Response | null> {
	/* ----------------------------- Love / unlove ----------------------------- */
	if (method === 'track.love' || method === 'track.unlove') {
		const match = await resolveSessionActor(params);
		if (!match) return lfmErrorResponse(9, 'Invalid session key', asJson, 401);
		const artist = (params.get('artist') || '').trim();
		const track = (params.get('track') || '').trim();
		if (!artist || !track) {
			return lfmErrorResponse(6, 'artist and track are required', asJson, 400);
		}
		const album = (params.get('album') || '').trim();
		const durRaw = Number.parseInt(params.get('duration') || '', 10);
		await recordLbFeedback({
			actorId: match.actor.id,
			recordingMbid: (params.get('mbid') || '').trim() || null,
			recordingMsid: null,
			score: method === 'track.love' ? 1 : 0,
			trackMetadata: {
				artist_name: artist,
				track_name: track,
				release_name: album || null,
				additional_info: {
					duration_ms: Number.isFinite(durRaw) && durRaw > 0 ? durRaw * 1000 : null
				}
			}
		});
		if (asJson) return lfmJson({ status: 'ok' });
		return lfmOkXml('  <status>ok</status>');
	}

	/* --------------------------- user.getRecentTracks ------------------------ */
	if (method === 'user.getrecenttracks') {
		const target = await resolveLfmUser(params);
		if (!target) return lfmErrorResponse(6, 'User not found', asJson, 404);
		const session = await resolveSessionActor(params);
		const canViewFollowersOnly = Boolean(
			session &&
			(session.actor.id === target.actor.id ||
				(await isAcceptedFollower(session.actor.id, target.actor.id)))
		);
		const limit = parsePositiveInt(params.get('limit'), 50, 200);
		const page = parsePositiveInt(params.get('page'), 1, 100000);

		const visibilities = canViewFollowersOnly
			? ['public', 'unlisted', 'followers']
			: ['public', 'unlisted'];
		const conditions = [
			eq(scrobbles.actorId, target.actor.id),
			inArray(scrobbles.visibility, visibilities)
		];
		const MAX_DATE_MS = 8_640_000_000_000_000;
		const fromRaw = Number.parseInt(params.get('from') || '', 10);
		const toRaw = Number.parseInt(params.get('to') || '', 10);
		if (Number.isFinite(fromRaw) && fromRaw > 0) {
			conditions.push(gte(scrobbles.listenedAt, new Date(Math.min(fromRaw * 1000, MAX_DATE_MS))));
		}
		if (Number.isFinite(toRaw) && toRaw > 0) {
			conditions.push(
				lte(scrobbles.listenedAt, new Date(Math.min(toRaw * 1000 + 999, MAX_DATE_MS)))
			);
		}

		const [countRow] = await db
			.select({ total: sql<number>`count(*)` })
			.from(scrobbles)
			.where(and(...conditions));
		const total = Number(countRow?.total ?? 0);
		const totalPages = Math.max(1, Math.ceil(total / limit));
		const safePage = Math.min(page, totalPages);
		const offset = (safePage - 1) * limit;

		const slice =
			total === 0
				? []
				: await db
						.select({
							id: scrobbles.id,
							trackName: scrobbles.trackName,
							artistName: scrobbles.artistName,
							albumName: scrobbles.albumName,
							listenedAt: scrobbles.listenedAt,
							recordingMbid: scrobbles.recordingMbid,
							releaseMbid: releases.mbid
						})
						.from(scrobbles)
						.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
						.where(and(...conditions))
						.orderBy(desc(scrobbles.listenedAt))
						.limit(limit)
						.offset(offset);

		if (asJson) {
			return lfmJson({
				recenttracks: {
					track: slice.map((r) => ({
						artist: { '#text': r.artistName, mbid: '' },
						name: r.trackName,
						album: { '#text': r.albumName, mbid: r.releaseMbid ?? '' },
						url: target.actor.uri,
						date: {
							uts: String(Math.floor(r.listenedAt.getTime() / 1000)),
							'#text': r.listenedAt.toUTCString()
						},
						mbid: r.recordingMbid ?? ''
					})),
					'@attr': {
						user: target.account.username,
						page: String(safePage),
						perPage: String(limit),
						totalPages: String(totalPages),
						total: String(total)
					}
				}
			});
		}
		const itemsXml = slice
			.map(
				(r) =>
					`    <track>\n      <name>${escapeXml(r.trackName)}</name>\n      <artist>${escapeXml(r.artistName)}</artist>\n      <album>${escapeXml(r.albumName)}</album>\n      <date uts="${Math.floor(r.listenedAt.getTime() / 1000)}">${escapeXml(r.listenedAt.toUTCString())}</date>\n    </track>`
			)
			.join('\n');
		return lfmOkXml(
			`  <recenttracks user="${escapeXml(target.account.username)}" page="${safePage}" perPage="${limit}" totalPages="${totalPages}" total="${total}">\n${itemsXml}\n  </recenttracks>`
		);
	}

	/* ---------------------------- user.getLovedTracks ------------------------ */
	if (method === 'user.getlovedtracks') {
		const target = await resolveLfmUser(params);
		if (!target) return lfmErrorResponse(6, 'User not found', asJson, 404);
		const session = await resolveSessionActor(params);
		const canViewFollowersOnly = Boolean(
			session &&
			(session.actor.id === target.actor.id ||
				(await isAcceptedFollower(session.actor.id, target.actor.id)))
		);
		const limit = parsePositiveInt(params.get('limit'), 50, 200);
		const page = parsePositiveInt(params.get('page'), 1, 100000);
		const likes = await getActorLikes(target.actor.id, {
			limit: 1000,
			offset: 0,
			includeFollowersOnly: canViewFollowersOnly
		});
		const { slice, total, totalPages, page: safePage } = paginate(likes.items, page, limit);

		if (asJson) {
			return lfmJson({
				lovedtracks: {
					track: slice.map((t) => ({
						artist: { '#text': t.artistName, mbid: '' },
						name: t.trackName,
						album: { '#text': t.albumName, mbid: '' },
						date: {
							uts: String(Math.floor(t.createdAt.getTime() / 1000)),
							'#text': t.createdAt.toUTCString()
						},
						url: target.actor.uri
					})),
					'@attr': {
						user: target.account.username,
						page: String(safePage),
						perPage: String(limit),
						totalPages: String(totalPages),
						total: String(total)
					}
				}
			});
		}
		const itemsXml = slice
			.map(
				(t) =>
					`    <track>\n      <name>${escapeXml(t.trackName)}</name>\n      <artist>${escapeXml(t.artistName)}</artist>\n      <album>${escapeXml(t.albumName)}</album>\n      <date uts="${Math.floor(t.createdAt.getTime() / 1000)}">${escapeXml(t.createdAt.toUTCString())}</date>\n    </track>`
			)
			.join('\n');
		return lfmOkXml(
			`  <lovedtracks user="${escapeXml(target.account.username)}" page="${safePage}" perPage="${limit}" totalPages="${totalPages}" total="${total}">\n${itemsXml}\n  </lovedtracks>`
		);
	}

	/* ------------------------ user.getTopArtists/Albums/Tracks --------------- */
	if (
		method === 'user.gettopartists' ||
		method === 'user.gettopalbums' ||
		method === 'user.gettoptracks'
	) {
		const target = await resolveLfmUser(params);
		if (!target) return lfmErrorResponse(6, 'User not found', asJson, 404);
		const session = await resolveSessionActor(params);
		const canViewFollowersOnly = Boolean(
			session &&
			(session.actor.id === target.actor.id ||
				(await isAcceptedFollower(session.actor.id, target.actor.id)))
		);
		const period = parseLfmPeriod(params.get('period'));
		const limit = parsePositiveInt(params.get('limit'), 50, 200);
		const page = parsePositiveInt(params.get('page'), 1, 100000);
		const category =
			method === 'user.gettopartists'
				? 'artists'
				: method === 'user.gettopalbums'
					? 'albums'
					: 'tracks';

		const chart = await getProfileChartPage(target.actor.id, {
			category,
			period,
			page,
			pageSize: limit,
			includeFollowersOnly: canViewFollowersOnly
		});

		const attr = {
			user: target.account.username,
			type: category,
			page: String(chart.page),
			perPage: String(chart.pageSize),
			totalPages: String(chart.totalPages),
			total: String(chart.totalCount)
		};

		if (asJson) {
			if (category === 'artists') {
				return lfmJson({
					topartists: {
						artist: chart.items.map((i) => ({
							name: (i as { artistName: string }).artistName,
							playcount: String((i as { playCount: number }).playCount),
							'@attr': { rank: String(i.rank) }
						})),
						'@attr': attr
					}
				});
			}
			if (category === 'albums') {
				return lfmJson({
					topalbums: {
						album: chart.items.map((i) => {
							const a = i as { albumName: string; artistName: string; playCount: number };
							return {
								name: a.albumName,
								artist: { name: a.artistName },
								playcount: String(a.playCount),
								'@attr': { rank: String(i.rank) }
							};
						}),
						'@attr': attr
					}
				});
			}
			return lfmJson({
				toptracks: {
					track: chart.items.map((i) => {
						const t = i as { trackName: string; artistName: string; playCount: number };
						return {
							name: t.trackName,
							artist: { name: t.artistName },
							playcount: String(t.playCount),
							'@attr': { rank: String(i.rank) }
						};
					}),
					'@attr': attr
				}
			});
		}

		const itemsXml = chart.items
			.map((i) => {
				const plays = (i as { playCount: number }).playCount;
				if (category === 'artists') {
					const a = i as { artistName: string };
					return `    <artist rank="${i.rank}">\n      <name>${escapeXml(a.artistName)}</name>\n      <playcount>${plays}</playcount>\n    </artist>`;
				}
				if (category === 'albums') {
					const a = i as { albumName: string; artistName: string };
					return `    <album rank="${i.rank}">\n      <name>${escapeXml(a.albumName)}</name>\n      <artist>${escapeXml(a.artistName)}</artist>\n      <playcount>${plays}</playcount>\n    </album>`;
				}
				const t = i as { trackName: string; artistName: string };
				return `    <track rank="${i.rank}">\n      <name>${escapeXml(t.trackName)}</name>\n      <artist>${escapeXml(t.artistName)}</artist>\n      <playcount>${plays}</playcount>\n    </track>`;
			})
			.join('\n');
		const rootTag =
			category === 'artists' ? 'topartists' : category === 'albums' ? 'topalbums' : 'toptracks';
		return lfmOkXml(
			`  <${rootTag} user="${escapeXml(target.account.username)}" page="${chart.page}" perPage="${chart.pageSize}" totalPages="${chart.totalPages}" total="${chart.totalCount}">\n${itemsXml}\n  </${rootTag}>`
		);
	}

	/* ------------------------------ user.getFriends -------------------------- */
	if (method === 'user.getfriends') {
		const target = await resolveLfmUser(params);
		if (!target) return lfmErrorResponse(6, 'User not found', asJson, 404);
		const session = await resolveSessionActor(params);
		const isSelfOrFollower = Boolean(
			session &&
			(session.actor.id === target.actor.id ||
				(await isAcceptedFollower(session.actor.id, target.actor.id)))
		);
		const isLocked =
			Boolean(target.account.requireFollowApproval) ||
			target.account.defaultVisibility === 'followers';
		const limit = parsePositiveInt(params.get('limit'), 50, 200);
		const page = parsePositiveInt(params.get('page'), 1, 100000);
		const rows =
			isLocked && !isSelfOrFollower
				? []
				: await db
						.select({
							handle: actors.handle,
							displayName: actors.displayName,
							uri: actors.uri,
							username: localAccounts.username
						})
						.from(apFollows)
						.innerJoin(actors, eq(apFollows.targetActorId, actors.id))
						.leftJoin(localAccounts, eq(localAccounts.actorId, actors.id))
						.where(
							and(eq(apFollows.followerActorId, target.actor.id), eq(apFollows.state, 'accepted'))
						)
						.orderBy(asc(apFollows.createdAt));
		const { slice, total, totalPages, page: safePage } = paginate(rows, page, limit);
		if (asJson) {
			return lfmJson({
				friends: {
					user: target.account.username,
					friend: slice.map((f) => ({
						name: f.username ?? f.handle,
						realname: f.displayName || f.handle,
						url: f.uri
					})),
					'@attr': {
						user: target.account.username,
						page: String(safePage),
						perPage: String(limit),
						totalPages: String(totalPages),
						total: String(total)
					}
				}
			});
		}
		const itemsXml = slice
			.map(
				(f) =>
					`    <user>\n      <name>${escapeXml(f.username ?? f.handle)}</name>\n      <realname>${escapeXml(f.displayName || f.handle)}</realname>\n      <url>${escapeXml(f.uri)}</url>\n    </user>`
			)
			.join('\n');
		return lfmOkXml(
			`  <friends for="${escapeXml(target.account.username)}" page="${safePage}" perPage="${limit}" totalPages="${totalPages}" total="${total}">\n${itemsXml}\n  </friends>`
		);
	}

	/* ---------------------------- user.getPersonalTags ----------------------- */
	if (method === 'user.getpersonaltags') {
		const target = await resolveLfmUser(params);
		if (!target) return lfmErrorResponse(6, 'User not found', asJson, 404);
		const tag = (params.get('tag') || '').trim();
		if (!tag) return lfmErrorResponse(6, 'tag is required', asJson, 400);
		const taggingType = (params.get('taggingtype') || 'artist').trim().toLowerCase();
		const entityType = parseTagEntityType(taggingType) ?? 'artist';
		const session = await resolveSessionActor(params);
		const isSelf = Boolean(session && session.actor.id === target.actor.id);
		const result = await getActorTaggedEntities(target.actor.id, tag, isSelf);
		const filtered = result.items.filter((i) => i.entity_type === entityType);
		const limit = parsePositiveInt(params.get('limit'), 50, 200);
		const page = parsePositiveInt(params.get('page'), 1, 100000);
		const { slice, total, totalPages, page: safePage } = paginate(filtered, page, limit);

		if (asJson) {
			return lfmJson({
				personaltags: {
					user: target.account.username,
					tag,
					'@attr': {
						page: String(safePage),
						perPage: String(limit),
						totalPages: String(totalPages),
						total: String(total)
					},
					[`${entityType}s`]: slice.map((i) => ({
						name: i.name,
						artist: i.artist,
						url: i.url
					}))
				}
			});
		}
		const itemsXml = slice
			.map(
				(i) =>
					`    <${entityType}>\n      <name>${escapeXml(i.name)}</name>\n      <artist>${escapeXml(i.artist)}</artist>\n      <url>${escapeXml(i.url)}</url>\n    </${entityType}>`
			)
			.join('\n');
		return lfmOkXml(
			`  <personaltags user="${escapeXml(target.account.username)}" tag="${escapeXml(tag)}" page="${safePage}" perPage="${limit}" totalPages="${totalPages}" total="${total}">\n${itemsXml}\n  </personaltags>`
		);
	}

	/* ---------------------- artist/album/track getInfo ----------------------- */
	if (method === 'artist.getinfo' || method === 'album.getinfo' || method === 'track.getinfo') {
		const artist = (params.get('artist') || '').trim();
		if (!artist) return lfmErrorResponse(6, 'artist is required', asJson, 400);
		const album = (params.get('album') || '').trim();
		const track = (params.get('track') || '').trim();
		const { getArtistEntityInfo, getAlbumEntityInfo, getTrackEntityInfo } =
			await import('./entities');
		try {
			if (method === 'artist.getinfo') {
				const info = await getArtistEntityInfo(artist);
				if (!info) return lfmErrorResponse(6, 'Artist not found', asJson, 404);
				if (asJson) {
					return lfmJson({
						artist: {
							name: info.artist,
							url: info.bio?.url ?? null,
							stats: {
								listeners: String(info.stats.total_listeners),
								playcount: String(info.stats.total_plays)
							},
							tags: { tag: info.tags.map((t) => ({ name: t.tag })) }
						}
					});
				}
				return lfmOkXml(
					`  <artist>\n    <name>${escapeXml(info.artist)}</name>\n    <stats>\n      <listeners>${info.stats.total_listeners}</listeners>\n      <playcount>${info.stats.total_plays}</playcount>\n    </stats>\n  </artist>`
				);
			}
			if (method === 'album.getinfo') {
				if (!album) return lfmErrorResponse(6, 'album is required', asJson, 400);
				const info = await getAlbumEntityInfo(artist, album);
				if (!info) return lfmErrorResponse(6, 'Album not found', asJson, 404);
				if (asJson) {
					return lfmJson({
						album: {
							name: info.album,
							artist: info.artist,
							stats: {
								listeners: String(info.stats.total_listeners),
								playcount: String(info.stats.total_plays)
							},
							tags: { tag: info.tags.map((t) => ({ name: t.tag })) }
						}
					});
				}
				return lfmOkXml(
					`  <album>\n    <name>${escapeXml(info.album ?? '')}</name>\n    <artist>${escapeXml(info.artist)}</artist>\n    <stats>\n      <listeners>${info.stats.total_listeners}</listeners>\n      <playcount>${info.stats.total_plays}</playcount>\n    </stats>\n  </album>`
				);
			}
			if (!track) return lfmErrorResponse(6, 'track is required', asJson, 400);
			const info = await getTrackEntityInfo(artist, track);
			if (!info) return lfmErrorResponse(6, 'Track not found', asJson, 404);
			if (asJson) {
				return lfmJson({
					track: {
						name: info.track,
						artist: { name: info.artist },
						album: { '#text': info.album ?? '' },
						stats: {
							listeners: String(info.stats.total_listeners),
							playcount: String(info.stats.total_plays)
						},
						tags: { tag: info.tags.map((t) => ({ name: t.tag })) }
					}
				});
			}
			return lfmOkXml(
				`  <track>\n    <name>${escapeXml(info.track ?? '')}</name>\n    <artist>${escapeXml(info.artist)}</artist>\n    <stats>\n      <listeners>${info.stats.total_listeners}</listeners>\n      <playcount>${info.stats.total_plays}</playcount>\n    </stats>\n  </track>`
			);
		} catch {
			return lfmErrorResponse(6, 'Not found', asJson, 404);
		}
	}

	/* ---------------------- artist/album/track addTags/removeTag/getTags ----- */
	const tagMethodMatch = /^(artist|album|track)\.(addtags|removetag|gettags)$/.exec(method);
	if (tagMethodMatch) {
		const entityType = tagMethodMatch[1] as TagEntityType;
		const action = tagMethodMatch[2];
		const entity = parseEntityTagParams(params);
		if (!entity) return lfmErrorResponse(6, 'artist is required', asJson, 400);
		if (entity.entityType !== entityType) {
			// Ensure the specific entity type has its identifying field
			if (entityType === 'album' && !entity.album) {
				return lfmErrorResponse(6, 'album is required', asJson, 400);
			}
			if (entityType === 'track' && !entity.track) {
				return lfmErrorResponse(6, 'track is required', asJson, 400);
			}
		}
		const normalizedEntity =
			entityType === 'artist'
				? { entityType, artist: entity.artist }
				: entityType === 'album'
					? { entityType, artist: entity.artist, album: entity.album ?? '' }
					: { entityType, artist: entity.artist, track: entity.track ?? '' };

		if (action === 'gettags') {
			const session = await resolveSessionActor(params);
			const built = buildEntityTagKey({
				entityType,
				artist: normalizedEntity.artist,
				album: normalizedEntity.album ?? null,
				track: normalizedEntity.track ?? null
			});
			const tags = built
				? await getEntityPersonalTags({
						entityType,
						normalizedEntityKey: built.normalizedKey,
						viewerActorId: session?.actor.id ?? null
					}).catch(() => null)
				: null;
			if (asJson) {
				return lfmJson({
					tags: {
						tag: (tags?.userTags ?? []).map((t) => ({ name: t.tag, count: t.count })),
						'@attr': { artist: normalizedEntity.artist }
					}
				});
			}
			return lfmOkXml(
				`  <tags artist="${escapeXml(normalizedEntity.artist)}">\n${(tags?.userTags ?? []).map((t) => `    <tag><name>${escapeXml(t.tag)}</name><count>${t.count}</count></tag>`).join('\n')}\n  </tags>`
			);
		}

		const match = await resolveSessionActor(params);
		if (!match) return lfmErrorResponse(9, 'Invalid session key', asJson, 401);

		if (action === 'addtags') {
			const rawTags = params.get('tags') || '';
			const tags = rawTags
				.split(',')
				.map((t) => t.trim())
				.filter(Boolean)
				.slice(0, 10);
			if (tags.length === 0) return lfmErrorResponse(6, 'tags are required', asJson, 400);
			try {
				const result = addActorEntityTags({
					actorId: match.actor.id,
					entityType,
					artist: normalizedEntity.artist,
					album: normalizedEntity.album ?? null,
					track: normalizedEntity.track ?? null,
					tags,
					visibility: 'public'
				});
				if (asJson) return lfmJson({ tags: result.map((t) => ({ name: t })) });
				return lfmOkXml(
					`  <tags>${result.map((t) => `<tag>${escapeXml(t)}</tag>`).join('')}</tags>`
				);
			} catch (err) {
				return lfmErrorResponse(
					6,
					err instanceof Error ? err.message : 'Invalid tags',
					asJson,
					400
				);
			}
		}

		// removetag
		const tag = (params.get('tag') || '').trim();
		if (!tag) return lfmErrorResponse(6, 'tag is required', asJson, 400);
		try {
			const result = removeActorEntityTag({
				actorId: match.actor.id,
				entityType,
				artist: normalizedEntity.artist,
				album: normalizedEntity.album ?? null,
				track: normalizedEntity.track ?? null,
				tag
			});
			if (asJson) return lfmJson({ tags: result.map((t) => ({ name: t })) });
			return lfmOkXml(`  <tags>${result.map((t) => `<tag>${escapeXml(t)}</tag>`).join('')}</tags>`);
		} catch (err) {
			return lfmErrorResponse(6, err instanceof Error ? err.message : 'Invalid tag', asJson, 400);
		}
	}

	return null;
}
