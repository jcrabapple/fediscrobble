import { and, asc, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { db } from './db';
import { actors, releases, rotationItems, scrobbles } from './db/schema';
import { lookupAlbumArtwork, normalizeAlbumKey, normalizeKeyPart } from './metadata';
import type { ScrobbleVisibility } from './scrobble';
import { assertPublicHttpUrl } from './url';

export type CompatibilityPeriod = '30d' | 'all';

export interface TasteComparison {
	period: CompatibilityPeriod;
	score: number;
	label: string;
	actorA: { id: string; handle: string; displayName: string; totalScrobbles: number };
	actorB: { id: string; handle: string; displayName: string; totalScrobbles: number };
	sharedArtists: Array<{ artistName: string; playsA: number; playsB: number }>;
	sharedAlbums: Array<{
		artistName: string;
		albumName: string;
		playsA: number;
		playsB: number;
		coverUrl: string | null;
	}>;
	recommendationsForA: Array<{
		artistName: string;
		playsB: number;
		sampleAlbum: string | null;
		coverUrl: string | null;
	}>;
}

export interface MilestoneBadge {
	id: string;
	title: string;
	detail: string;
	category: 'plays' | 'streak' | 'album' | 'discovery';
}

export interface MilestonesAndStreaks {
	currentStreakDays: number;
	longestStreakDays: number;
	activeDaysTotal: number;
	uniqueArtists: number;
	uniqueAlbums: number;
	totalScrobbles: number;
	recentNewArtists: string[];
	badges: MilestoneBadge[];
}

export const MAX_ROTATION_ITEMS = 10;

function compatibilityLabel(score: number): string {
	if (score >= 85) return 'Soulmates';
	if (score >= 65) return 'Super';
	if (score >= 45) return 'High';
	if (score >= 25) return 'Medium';
	if (score > 0) return 'Low';
	return 'Fresh Discovery';
}

async function getArtistAndAlbumVectors(
	actorId: string,
	period: CompatibilityPeriod,
	includeFollowersOnly: boolean
) {
	const allowed: ScrobbleVisibility[] = includeFollowersOnly
		? ['public', 'unlisted', 'followers']
		: ['public', 'unlisted'];

	const since = period === '30d' ? new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) : null;
	const base = and(eq(scrobbles.actorId, actorId), inArray(scrobbles.visibility, allowed));
	const whereClause = since ? and(base, gte(scrobbles.listenedAt, since)) : base;

	const [artistRows, albumRows] = await Promise.all([
		db
			.select({
				artistName: scrobbles.artistName,
				plays: sql<number>`count(*)`.as('plays')
			})
			.from(scrobbles)
			.where(whereClause)
			.groupBy(scrobbles.normalizedArtistKey),
		db
			.select({
				artistName: releases.artistName,
				albumName: releases.albumName,
				coverUrl: releases.coverUrl,
				plays: sql<number>`count(*)`.as('plays')
			})
			.from(scrobbles)
			.innerJoin(releases, eq(scrobbles.releaseId, releases.id))
			.where(whereClause)
			.groupBy(releases.id)
	]);

	const artists = new Map<string, { displayName: string; plays: number }>();
	let totalScrobbles = 0;
	for (const row of artistRows) {
		const plays = Number(row.plays);
		totalScrobbles += plays;
		const key = normalizeKeyPart(row.artistName);
		if (!key) continue;
		const existing = artists.get(key);
		if (existing) {
			existing.plays += plays;
		} else {
			artists.set(key, { displayName: row.artistName, plays });
		}
	}

	const albums = new Map<
		string,
		{ artistName: string; albumName: string; coverUrl: string | null; plays: number }
	>();
	for (const row of albumRows) {
		const plays = Number(row.plays);
		const key = normalizeAlbumKey(row.artistName, row.albumName);
		if (!key) continue;
		const existing = albums.get(key);
		if (existing) {
			existing.plays += plays;
			if (!existing.coverUrl && row.coverUrl) existing.coverUrl = row.coverUrl;
		} else {
			albums.set(key, {
				artistName: row.artistName,
				albumName: row.albumName,
				coverUrl: row.coverUrl,
				plays
			});
		}
	}

	return { artists, albums, totalScrobbles };
}

export async function computeTasteCompatibility(
	actorAId: string,
	actorBId: string,
	options?: {
		period?: CompatibilityPeriod;
		includeFollowersOnlyA?: boolean;
		includeFollowersOnlyB?: boolean;
	}
): Promise<TasteComparison | null> {
	const period: CompatibilityPeriod = options?.period === 'all' ? 'all' : '30d';

	const [actorARow, actorBRow, vecA, vecB] = await Promise.all([
		db
			.select()
			.from(actors)
			.where(eq(actors.id, actorAId))
			.limit(1)
			.then((r) => r[0]),
		db
			.select()
			.from(actors)
			.where(eq(actors.id, actorBId))
			.limit(1)
			.then((r) => r[0]),
		getArtistAndAlbumVectors(actorAId, period, Boolean(options?.includeFollowersOnlyA)),
		getArtistAndAlbumVectors(actorBId, period, Boolean(options?.includeFollowersOnlyB))
	]);

	if (!actorARow || !actorBRow) return null;

	// Weighted cosine similarity on log-dampened artist vectors + Jaccard overlap
	let dot = 0;
	let normA = 0;
	let normB = 0;
	let sharedCount = 0;
	const sharedArtists: Array<{
		artistName: string;
		playsA: number;
		playsB: number;
		weight: number;
	}> = [];

	for (const [key, aVal] of vecA.artists) {
		const wA = 1 + Math.log(aVal.plays);
		normA += wA * wA;
		const bVal = vecB.artists.get(key);
		if (bVal) {
			sharedCount += 1;
			const wB = 1 + Math.log(bVal.plays);
			dot += wA * wB;
			sharedArtists.push({
				artistName: aVal.displayName,
				playsA: aVal.plays,
				playsB: bVal.plays,
				weight: Math.sqrt(aVal.plays * bVal.plays)
			});
		}
	}

	for (const [, bVal] of vecB.artists) {
		const wB = 1 + Math.log(bVal.plays);
		normB += wB * wB;
	}

	const cosine = normA > 0 && normB > 0 ? dot / (Math.sqrt(normA) * Math.sqrt(normB)) : 0;
	const unionSize = vecA.artists.size + vecB.artists.size - sharedCount;
	const jaccard = unionSize > 0 ? sharedCount / unionSize : 0;
	const rawScore = (cosine * 0.75 + jaccard * 0.25) * 100;
	const score = Math.min(100, Math.max(0, Math.round(rawScore)));

	sharedArtists.sort((x, y) => y.weight - x.weight);

	const sharedAlbums: Array<{
		artistName: string;
		albumName: string;
		playsA: number;
		playsB: number;
		coverUrl: string | null;
		weight: number;
	}> = [];
	for (const [key, aAlb] of vecA.albums) {
		const bAlb = vecB.albums.get(key);
		if (bAlb) {
			sharedAlbums.push({
				artistName: aAlb.artistName,
				albumName: aAlb.albumName,
				playsA: aAlb.plays,
				playsB: bAlb.plays,
				coverUrl: aAlb.coverUrl ?? bAlb.coverUrl,
				weight: Math.sqrt(aAlb.plays * bAlb.plays)
			});
		}
	}
	sharedAlbums.sort((x, y) => y.weight - x.weight);

	// Build a lookup of B's top album per artist for recommendations
	const bTopAlbumByArtist = new Map<
		string,
		{ albumName: string; coverUrl: string | null; plays: number }
	>();
	for (const [, alb] of vecB.albums) {
		const aKey = normalizeKeyPart(alb.artistName);
		const prev = bTopAlbumByArtist.get(aKey);
		if (!prev || alb.plays > prev.plays) {
			bTopAlbumByArtist.set(aKey, {
				albumName: alb.albumName,
				coverUrl: alb.coverUrl,
				plays: alb.plays
			});
		}
	}

	const recommendationsForA = [...vecB.artists.entries()]
		.filter(([key]) => !vecA.artists.has(key))
		.sort((a, b) => b[1].plays - a[1].plays)
		.slice(0, 5)
		.map(([key, val]) => {
			const topAlb = bTopAlbumByArtist.get(key);
			return {
				artistName: val.displayName,
				playsB: val.plays,
				sampleAlbum: topAlb?.albumName ?? null,
				coverUrl: topAlb?.coverUrl ?? null
			};
		});

	return {
		period,
		score,
		label: compatibilityLabel(score),
		actorA: {
			id: actorARow.id,
			handle: actorARow.handle,
			displayName: actorARow.displayName || actorARow.handle,
			totalScrobbles: vecA.totalScrobbles
		},
		actorB: {
			id: actorBRow.id,
			handle: actorBRow.handle,
			displayName: actorBRow.displayName || actorBRow.handle,
			totalScrobbles: vecB.totalScrobbles
		},
		sharedArtists: sharedArtists.slice(0, 8).map(({ artistName, playsA, playsB }) => ({
			artistName,
			playsA,
			playsB
		})),
		sharedAlbums: sharedAlbums
			.slice(0, 6)
			.map(({ artistName, albumName, playsA, playsB, coverUrl }) => ({
				artistName,
				albumName,
				playsA,
				playsB,
				coverUrl
			})),
		recommendationsForA
	};
}

export function getActorMilestonesAndStreaks(
	actorId: string,
	includeFollowersOnly = false,
	now = new Date()
): Promise<MilestonesAndStreaks> {
	const allowed: ScrobbleVisibility[] = includeFollowersOnly
		? ['public', 'unlisted', 'followers']
		: ['public', 'unlisted'];

	const nowMs = now.getTime();
	const weekAgoMs = nowMs - 7 * 24 * 60 * 60 * 1000;

	const artistBranches = sql.join(
		allowed.map(
			(vis) =>
				sql`SELECT ${scrobbles.normalizedArtistKey} AS k, count(*) AS plays, min(${scrobbles.listenedAt}) AS first_at FROM ${scrobbles} WHERE ${scrobbles.actorId} = ${actorId} AND ${scrobbles.visibility} = ${vis} GROUP BY ${scrobbles.normalizedArtistKey}`
		),
		sql` UNION ALL `
	);

	const albumBranches = sql.join(
		allowed.map(
			(vis) =>
				sql`SELECT ${scrobbles.releaseId} AS release_id, count(*) AS plays FROM ${scrobbles} WHERE ${scrobbles.actorId} = ${actorId} AND ${scrobbles.visibility} = ${vis} AND ${scrobbles.releaseId} IS NOT NULL GROUP BY ${scrobbles.releaseId}`
		),
		sql` UNION ALL `
	);

	const visibilityList = sql.join(
		allowed.map((vis) => sql`${vis}`),
		sql`, `
	);

	const artistSummary = db.get<{
		total_scrobbles: number;
		unique_artists: number;
		recent_artists_json: string;
	}>(sql`
		WITH artist_groups AS MATERIALIZED (
			SELECT k, sum(plays) AS plays, min(first_at) AS first_at
			FROM (${artistBranches})
			GROUP BY k
		)
		SELECT
			(SELECT coalesce(sum(plays), 0) FROM artist_groups) AS total_scrobbles,
			(SELECT count(*) FROM artist_groups WHERE k != '') AS unique_artists,
			(
				SELECT json_group_array(artist_name ORDER BY first_at DESC)
				FROM (
					SELECT
						ag.first_at,
						(
							SELECT s.artist_name
							FROM ${scrobbles} s
							WHERE s.actor_id = ${actorId}
								AND s.visibility IN (${visibilityList})
								AND s.normalized_artist_key = ag.k
								AND s.listened_at = ag.first_at
							LIMIT 1
						) AS artist_name
					FROM artist_groups ag
					WHERE ag.k != '' AND ag.first_at >= ${weekAgoMs}
					ORDER BY ag.first_at DESC
					LIMIT 5
				)
			) AS recent_artists_json
	`);

	const albumSummary = db.get<{
		unique_albums: number;
		top_artist_name: string | null;
		top_album_name: string | null;
		top_plays: number | null;
	}>(sql`
		WITH album_groups AS MATERIALIZED (
			SELECT release_id, sum(plays) AS plays
			FROM (${albumBranches})
			GROUP BY release_id
		),
		top_album AS (
			SELECT r.artist_name, r.album_name, ag.plays
			FROM album_groups ag
			INNER JOIN ${releases} r ON r.id = ag.release_id
			ORDER BY ag.plays DESC
			LIMIT 1
		)
		SELECT
			(SELECT count(*) FROM album_groups) AS unique_albums,
			ta.artist_name AS top_artist_name,
			ta.album_name AS top_album_name,
			ta.plays AS top_plays
		FROM (SELECT 1)
		LEFT JOIN top_album ta ON 1 = 1
	`);

	const activeDayRows = db.all<{ day_num: number }>(sql`
		WITH RECURSIVE days(ts) AS (
			SELECT min(${scrobbles.listenedAt})
			FROM ${scrobbles}
			WHERE ${scrobbles.actorId} = ${actorId}
				AND ${scrobbles.visibility} IN (${visibilityList})
				AND ${scrobbles.listenedAt} <= ${nowMs}
			UNION ALL
			SELECT (
				SELECT min(s.listened_at)
				FROM ${scrobbles} s
				WHERE s.actor_id = ${actorId}
					AND s.visibility IN (${visibilityList})
					AND s.listened_at >= (CAST(floor(days.ts / 86400000.0) AS INTEGER) + 1) * 86400000
					AND s.listened_at <= ${nowMs}
			)
			FROM days
			WHERE days.ts IS NOT NULL
		)
		SELECT CAST(floor(ts / 86400000.0) AS INTEGER) AS day_num
		FROM days
		WHERE ts IS NOT NULL
	`);

	const topAlbumRow =
		albumSummary?.top_artist_name != null && albumSummary?.top_album_name != null
			? {
					artistName: albumSummary.top_artist_name,
					albumName: albumSummary.top_album_name,
					plays: Number(albumSummary.top_plays ?? 0)
				}
			: undefined;

	let longestStreakDays = 0;
	let run = 0;
	for (let i = 0; i < activeDayRows.length; i++) {
		if (i === 0 || activeDayRows[i].day_num - activeDayRows[i - 1].day_num !== 1) {
			run = 1;
		} else {
			run += 1;
		}
		if (run > longestStreakDays) longestStreakDays = run;
	}

	let currentStreakDays = 0;
	if (activeDayRows.length > 0) {
		const todayDayNum = Math.floor(nowMs / 86_400_000);
		const lastDay = activeDayRows[activeDayRows.length - 1].day_num;
		const gapToToday = todayDayNum - lastDay;
		if (gapToToday === 0 || gapToToday === 1) {
			currentStreakDays = 1;
			for (let i = activeDayRows.length - 1; i > 0; i--) {
				if (activeDayRows[i].day_num - activeDayRows[i - 1].day_num === 1) {
					currentStreakDays += 1;
				} else {
					break;
				}
			}
		}
	}

	const recentNewArtists: string[] = artistSummary?.recent_artists_json
		? (JSON.parse(artistSummary.recent_artists_json) as Array<string | null>).filter(
				(name): name is string => typeof name === 'string'
			)
		: [];
	const totalScrobbles = Number(artistSummary?.total_scrobbles ?? 0);
	const uniqueArtists = Number(artistSummary?.unique_artists ?? 0);
	const uniqueAlbums = Number(albumSummary?.unique_albums ?? 0);
	const activeDaysTotal = activeDayRows.length;
	const badges: MilestoneBadge[] = [];

	if (totalScrobbles >= 10_000) {
		badges.push({
			id: 'plays-10k',
			title: '10K Club',
			detail: '10,000+ scrobbles',
			category: 'plays'
		});
	} else if (totalScrobbles >= 1000) {
		badges.push({
			id: 'plays-1k',
			title: '1K Club',
			detail: '1,000+ scrobbles',
			category: 'plays'
		});
	} else if (totalScrobbles >= 100) {
		badges.push({
			id: 'plays-100',
			title: '100 Club',
			detail: '100+ scrobbles',
			category: 'plays'
		});
	} else if (totalScrobbles >= 1) {
		badges.push({
			id: 'first-spin',
			title: 'First Spin',
			detail: 'Logged first scrobble',
			category: 'plays'
		});
	}

	if (longestStreakDays >= 30) {
		badges.push({
			id: 'streak-30',
			title: '30-Day Streak',
			detail: `Best streak: ${longestStreakDays} days`,
			category: 'streak'
		});
	} else if (longestStreakDays >= 7) {
		badges.push({
			id: 'streak-7',
			title: '7-Day Streak',
			detail: `Best streak: ${longestStreakDays} days`,
			category: 'streak'
		});
	} else if (longestStreakDays >= 3) {
		badges.push({
			id: 'streak-3',
			title: '3-Day Streak',
			detail: `Best streak: ${longestStreakDays} days`,
			category: 'streak'
		});
	}

	const topAlbumPlays = Number(topAlbumRow?.plays ?? 0);
	if (topAlbumRow && topAlbumPlays >= 100) {
		badges.push({
			id: 'album-100',
			title: 'Album Centurion',
			detail: `${topAlbumRow.artistName} · ${topAlbumRow.albumName} (${topAlbumPlays} plays)`,
			category: 'album'
		});
	} else if (topAlbumRow && topAlbumPlays >= 25) {
		badges.push({
			id: 'album-25',
			title: 'Heavy Rotation',
			detail: `${topAlbumRow.artistName} · ${topAlbumRow.albumName} (${topAlbumPlays} plays)`,
			category: 'album'
		});
	}

	if (uniqueArtists >= 100) {
		badges.push({
			id: 'artists-100',
			title: 'Crate Digger',
			detail: `${uniqueArtists} unique artists`,
			category: 'discovery'
		});
	} else if (uniqueArtists >= 25) {
		badges.push({
			id: 'artists-25',
			title: 'Explorer',
			detail: `${uniqueArtists} unique artists`,
			category: 'discovery'
		});
	}

	if (recentNewArtists.length > 0) {
		badges.push({
			id: 'new-artist',
			title: 'Fresh Discovery',
			detail: `First spin: ${recentNewArtists[0]}`,
			category: 'discovery'
		});
	}

	return Promise.resolve({
		currentStreakDays,
		longestStreakDays,
		activeDaysTotal,
		uniqueArtists,
		uniqueAlbums,
		totalScrobbles,
		recentNewArtists,
		badges
	});
}

export async function getRotationCrate(actorId: string) {
	return db
		.select()
		.from(rotationItems)
		.where(eq(rotationItems.actorId, actorId))
		.orderBy(asc(rotationItems.position), desc(rotationItems.createdAt));
}

export async function addRotationItem(
	actorId: string,
	input: {
		artistName: string;
		albumName: string;
		coverUrl?: string | null;
		note?: string;
		releaseId?: string | null;
		source?: 'catalog' | 'custom';
	}
) {
	let artistName = input.artistName.trim();
	let albumName = input.albumName.trim();
	if (!artistName || !albumName) {
		throw new Error('artistName and albumName are required');
	}

	const entitySource: 'catalog' | 'custom' | null =
		input.source === 'catalog' || input.source === 'custom' ? input.source : null;
	let releaseId: string | null = null;
	let coverUrl: string | null = null;

	if (input.coverUrl && input.coverUrl.trim()) {
		coverUrl = assertPublicHttpUrl(input.coverUrl, 'cover URL').href;
	}

	if (entitySource !== 'custom') {
		let matchedRelease: typeof releases.$inferSelect | undefined;
		const requestedReleaseId = input.releaseId?.trim() || null;
		if (requestedReleaseId) {
			const [byId] = await db
				.select()
				.from(releases)
				.where(eq(releases.id, requestedReleaseId))
				.limit(1);
			matchedRelease = byId;
		}
		if (!matchedRelease) {
			const key = normalizeAlbumKey(artistName, albumName);
			const [byKey] = await db
				.select()
				.from(releases)
				.where(eq(releases.normalizedKey, key))
				.limit(1);
			matchedRelease = byKey;
		}

		if (matchedRelease) {
			releaseId = matchedRelease.id;
			if (entitySource === 'catalog') {
				artistName = matchedRelease.artistName;
				albumName = matchedRelease.albumName;
			}
			if (!coverUrl) {
				coverUrl = matchedRelease.coverUrl ?? null;
			}
		}

		if (!coverUrl) {
			coverUrl = await lookupAlbumArtwork(artistName, albumName);
		}
	}

	const existing = await getRotationCrate(actorId);
	if (existing.length >= MAX_ROTATION_ITEMS) {
		throw new Error(`Current Rotation crate is limited to ${MAX_ROTATION_ITEMS} albums`);
	}

	const nextPosition = existing.length > 0 ? Math.max(...existing.map((i) => i.position)) + 1 : 0;

	const [inserted] = await db
		.insert(rotationItems)
		.values({
			actorId,
			releaseId,
			entitySource,
			artistName,
			albumName,
			coverUrl,
			note: (input.note ?? '').trim().slice(0, 200),
			position: nextPosition
		})
		.returning();

	return inserted;
}

export async function removeRotationItem(actorId: string, itemId: string) {
	await db
		.delete(rotationItems)
		.where(and(eq(rotationItems.id, itemId), eq(rotationItems.actorId, actorId)));
}

export function buildRotationOrderedCollection(
	origin: string,
	username: string,
	actorUri: string,
	items: Array<typeof rotationItems.$inferSelect>
) {
	const collectionId = `${origin}/users/${encodeURIComponent(username)}/rotation`;
	return {
		'@context': ['https://www.w3.org/ns/activitystreams'],
		id: collectionId,
		type: 'OrderedCollection',
		name: `Current Rotation for @${username}`,
		attributedTo: actorUri,
		totalItems: items.length,
		orderedItems: items.map((item) => ({
			id: `${collectionId}#${encodeURIComponent(item.id)}`,
			type: 'Audio',
			name: item.albumName,
			summary: `${item.artistName} — ${item.albumName}`,
			attributedTo: [{ type: 'Person', name: item.artistName }],
			...(item.note ? { content: item.note } : {}),
			...(item.coverUrl ? { icon: { type: 'Image', url: item.coverUrl } } : {}),
			published: item.createdAt.toISOString()
		}))
	};
}
