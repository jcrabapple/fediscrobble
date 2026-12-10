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
			.groupBy(scrobbles.artistName),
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

function utcDayKey(date: Date): string {
	return date.toISOString().slice(0, 10);
}

function diffUtcDays(dayA: string, dayB: string): number {
	const a = Date.parse(`${dayA}T00:00:00Z`);
	const b = Date.parse(`${dayB}T00:00:00Z`);
	return Math.round((a - b) / 86_400_000);
}

export async function getActorMilestonesAndStreaks(
	actorId: string,
	includeFollowersOnly = false,
	now = new Date()
): Promise<MilestonesAndStreaks> {
	const allowed: ScrobbleVisibility[] = includeFollowersOnly
		? ['public', 'unlisted', 'followers']
		: ['public', 'unlisted'];

	const whereClause = and(eq(scrobbles.actorId, actorId), inArray(scrobbles.visibility, allowed));

	const [playRows, topAlbumRow] = await Promise.all([
		db
			.select({
				artistName: scrobbles.artistName,
				releaseId: scrobbles.releaseId,
				listenedAt: scrobbles.listenedAt
			})
			.from(scrobbles)
			.where(whereClause)
			.orderBy(asc(scrobbles.listenedAt)),
		db
			.select({
				artistName: releases.artistName,
				albumName: releases.albumName,
				plays: sql<number>`count(*)`.as('plays')
			})
			.from(scrobbles)
			.innerJoin(releases, eq(scrobbles.releaseId, releases.id))
			.where(whereClause)
			.groupBy(releases.id)
			.orderBy(desc(sql`count(*)`))
			.limit(1)
			.then((r) => r[0])
	]);

	const daySet = new Set<string>();
	const artistFirstSeen = new Map<string, { displayName: string; firstAt: Date }>();
	const albumSet = new Set<string>();

	const nowMs = now.getTime();
	for (const row of playRows) {
		if (row.listenedAt.getTime() <= nowMs) {
			daySet.add(utcDayKey(row.listenedAt));
		}
		if (row.releaseId) albumSet.add(row.releaseId);
		const key = normalizeKeyPart(row.artistName);
		if (key && !artistFirstSeen.has(key)) {
			artistFirstSeen.set(key, { displayName: row.artistName, firstAt: row.listenedAt });
		}
	}

	const sortedDays = [...daySet].sort();
	let longestStreakDays = 0;
	let run = 0;
	for (let i = 0; i < sortedDays.length; i++) {
		if (i === 0 || diffUtcDays(sortedDays[i], sortedDays[i - 1]) !== 1) {
			run = 1;
		} else {
			run += 1;
		}
		if (run > longestStreakDays) longestStreakDays = run;
	}

	let currentStreakDays = 0;
	if (sortedDays.length > 0) {
		const todayKey = utcDayKey(now);
		const lastDay = sortedDays[sortedDays.length - 1];
		const gapToToday = diffUtcDays(todayKey, lastDay);
		if (gapToToday === 0 || gapToToday === 1) {
			currentStreakDays = 1;
			for (let i = sortedDays.length - 1; i > 0; i--) {
				if (diffUtcDays(sortedDays[i], sortedDays[i - 1]) === 1) {
					currentStreakDays += 1;
				} else {
					break;
				}
			}
		}
	}

	const weekAgoMs = now.getTime() - 7 * 24 * 60 * 60 * 1000;
	const recentNewArtists = [...artistFirstSeen.values()]
		.filter((v) => v.firstAt.getTime() >= weekAgoMs)
		.sort((a, b) => b.firstAt.getTime() - a.firstAt.getTime())
		.slice(0, 5)
		.map((v) => v.displayName);

	const totalScrobbles = playRows.length;
	const uniqueArtists = artistFirstSeen.size;
	const uniqueAlbums = albumSet.size;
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

	return {
		currentStreakDays,
		longestStreakDays,
		activeDaysTotal: sortedDays.length,
		uniqueArtists,
		uniqueAlbums,
		totalScrobbles,
		recentNewArtists,
		badges
	};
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
	}
) {
	const artistName = input.artistName.trim();
	const albumName = input.albumName.trim();
	if (!artistName || !albumName) {
		throw new Error('artistName and albumName are required');
	}

	let coverUrl: string | null;
	if (input.coverUrl && input.coverUrl.trim()) {
		coverUrl = assertPublicHttpUrl(input.coverUrl, 'cover URL').href;
	} else {
		// Look up known release artwork if available
		const key = normalizeAlbumKey(artistName, albumName);
		const [rel] = await db
			.select({
				coverUrl: releases.coverUrl
			})
			.from(releases)
			.where(eq(releases.normalizedKey, key))
			.limit(1);
		coverUrl = rel?.coverUrl ?? (await lookupAlbumArtwork(artistName, albumName));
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
