import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from './db';
import { actors, nowPlaying, releases, rotationItems, scrobbles } from './db/schema';
import {
	ARTWORK_RESOLVER_VERSION,
	cleanAlbumForArtworkSearch,
	extractPrimaryArtist,
	isReleaseArtworkEligible,
	lookupTrackArtwork,
	normalizeAlbumKey,
	normalizeArtworkUrl,
	normalizeTrackKey,
	parseReleaseMetadata,
	queueMissingArtworkLookups,
	resolveReleaseArtwork,
	runArtworkBackfillPass,
	scoreAlbumCandidate,
	setMusicBrainzRateLimitMsForTest,
	stripEditionSuffixes,
	waitMusicBrainzRateLimit
} from './metadata';
import { getProfileStats } from './scrobble';

function requestUrl(input: string | URL | Request): string {
	if (typeof input === 'string') return input;
	if (input instanceof URL) return input.href;
	return input.url;
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' }
	});
}

describe('metadata normalization', () => {
	it('strips noisy edition and remaster suffixes', () => {
		expect(stripEditionSuffixes('Peripheral Vision (Deluxe Edition)')).toBe('Peripheral Vision');
		expect(stripEditionSuffixes('Dizzy On The Comedown - 2015 Remaster')).toBe(
			'Dizzy On The Comedown'
		);
		expect(stripEditionSuffixes('Alkaline Trio [Explicit]')).toBe('Alkaline Trio');
	});

	it('produces identical normalized keys across remastered variants', () => {
		expect(normalizeTrackKey('Turnover', 'Cutting My Fingers Off')).toBe(
			normalizeTrackKey('Turnover', 'Cutting My Fingers Off (Remastered 2020)')
		);
		expect(normalizeAlbumKey('Sleep Token', 'Take Me Back To Eden (Deluxe Edition)')).toBe(
			normalizeAlbumKey('sleep token', 'Take Me Back to Eden')
		);
	});

	it('preserves non-Latin Unicode scripts and avoids truncating Episode/Epilogue titles', () => {
		expect(stripEditionSuffixes('Star Wars - Episode IV')).toBe('Star Wars - Episode IV');
		expect(stripEditionSuffixes('STARSET - Epilogue')).toBe('STARSET - Epilogue');
		expect(stripEditionSuffixes('New Track - EP')).toBe('New Track');

		const jpA = normalizeAlbumKey('宇多田ヒカル', 'First Love');
		const jpB = normalizeAlbumKey('椎名林檎', '無罪モラトリアム');
		expect(jpA).not.toBe('::');
		expect(jpB).not.toBe('::');
		expect(jpA).not.toBe(jpB);

		expect(normalizeTrackKey('!!!', 'Chk Chk Chk')).not.toBe('::chk chk chk');
	});

	it('resists ReDoS on adversarial bracketed edition strings and preserves (Live)/(Version)', () => {
		const adversarial = `Track (${' live'.repeat(2000)}`;
		const start = performance.now();
		const cleaned = stripEditionSuffixes(adversarial);
		const elapsedMs = performance.now() - start;

		expect(elapsedMs).toBeLessThan(100);
		expect(cleaned.length).toBeGreaterThan(0);
		expect(stripEditionSuffixes('Song Name (Live at Red Rocks)')).toBe(
			'Song Name (Live at Red Rocks)'
		);
		expect(stripEditionSuffixes("Song Name (Taylor's Version)")).toBe(
			"Song Name (Taylor's Version)"
		);
		expect(stripEditionSuffixes('Song Name [2024 Remaster]')).toBe('Song Name');
		expect(stripEditionSuffixes('Song Name （Remastered）')).toBe('Song Name');
		expect(normalizeTrackKey('宇多田ヒカル', 'が')).not.toBe(
			normalizeTrackKey('宇多田ヒカル', 'か')
		);
		expect(normalizeTrackKey('Artist', 'Song (Live)')).not.toBe(
			normalizeTrackKey('Artist', 'Song')
		);
		// Preserves Indic/Thai combining marks (\p{M}) in keys
		expect(normalizeTrackKey('Artist', 'क\u093e')).not.toBe(normalizeTrackKey('Artist', 'क'));
	});

	it('cleans EP/Single suffixes and extracts primary artists for artwork search', () => {
		expect(cleanAlbumForArtworkSearch('What A Pleasure (EP)')).toBe('What A Pleasure');
		expect(cleanAlbumForArtworkSearch('AMERICAN MOTOR SPORTS (420CC EDITION)')).toBe(
			'AMERICAN MOTOR SPORTS'
		);
		expect(cleanAlbumForArtworkSearch('Midnight City [Single]')).toBe('Midnight City');
		expect(cleanAlbumForArtworkSearch('Something EP')).toBe('Something');

		expect(extractPrimaryArtist('Courtney Barnett, Kurt Vile')).toBe('Courtney Barnett');
		expect(extractPrimaryArtist('Sleep Token feat. Someone')).toBe('Sleep Token');
		expect(extractPrimaryArtist('Tyler, The Creator')).toBe('Tyler, The Creator');
		expect(extractPrimaryArtist('Simon & Garfunkel')).toBe('Simon');
	});

	it('normalizes artwork URLs, upgrades known CDNs to HTTPS, and rejects placeholders', () => {
		expect(normalizeArtworkUrl('http://coverartarchive.org/release/abc/123-500.jpg')).toBe(
			'https://coverartarchive.org/release/abc/123-500.jpg'
		);
		expect(normalizeArtworkUrl('http://cdn-images.dzcdn.net/images/cover/abc123/500x500.jpg')).toBe(
			'https://cdn-images.dzcdn.net/images/cover/abc123/500x500.jpg'
		);
		expect(normalizeArtworkUrl('http://untrusted.example/cover.jpg')).toBeNull();
		expect(
			normalizeArtworkUrl('https://cdn-images.dzcdn.net/images/cover//500x500-000000-80-0-0.jpg')
		).toBeNull();
		expect(
			normalizeArtworkUrl(
				'https://cdn-images.dzcdn.net/images/cover/d41d8cd98f00b204e9800998ecf8427e/500x500-000000-80-0-0.jpg'
			)
		).toBeNull();
	});

	it('scores candidate artist/album matches accurately and rejects compilations or mismatches', () => {
		expect(
			scoreAlbumCandidate({
				candidateArtist: 'Beach Fossils',
				candidateAlbum: 'What a Pleasure',
				targetArtist: 'Beach Fossils',
				targetAlbum: 'What A Pleasure (EP)'
			})
		).toBeGreaterThan(0.95);

		expect(
			scoreAlbumCandidate({
				candidateArtist: 'Courtney Barnett & Kurt Vile',
				candidateAlbum: 'Lotta Sea Lice',
				targetArtist: 'Courtney Barnett, Kurt Vile',
				targetAlbum: 'Lotta Sea Lice'
			})
		).toBeGreaterThan(0.95);

		expect(
			scoreAlbumCandidate({
				candidateArtist: 'Various Artists',
				candidateAlbum: 'Gemini',
				targetArtist: 'Wild Nothing',
				targetAlbum: 'Gemini'
			})
		).toBe(0);

		expect(
			scoreAlbumCandidate({
				candidateArtist: 'Day Wave',
				candidateAlbum: 'Completely Different Album',
				targetArtist: 'Day Wave',
				targetAlbum: 'Gone'
			})
		).toBe(0);
	});
});

describe('multi-provider artwork resolver and backfill pipeline', () => {
	let artworkActorId: string;
	const originalDisableEnv = process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH;

	beforeAll(async () => {
		const [actor] = await db
			.insert(actors)
			.values({
				uri: 'https://fediscrobble.app/users/artworktester',
				handle: '@artworktester@fediscrobble.app',
				displayName: 'Artwork Tester',
				isLocal: true
			})
			.returning({ id: actors.id });
		artworkActorId = actor.id;
	});

	beforeEach(() => {
		process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH = '0';
		setMusicBrainzRateLimitMsForTest(0);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		if (originalDisableEnv === undefined) {
			delete process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH;
		} else {
			process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH = originalDisableEnv;
		}
	});

	it('falls back to MusicBrainz release-group Cover Art Archive when a release MBID has no direct art and propagates to nowPlaying and rotationItems', async () => {
		const releaseMbid = '98174762-4674-4382-827f-db7248c4806c';
		const releaseGroupMbid = 'rg-wild-nothing-gemini-0001';

		const [rel] = await db
			.insert(releases)
			.values({
				mbid: releaseMbid,
				artistName: 'Wild Nothing',
				albumName: 'Gemini',
				normalizedKey: normalizeAlbumKey('Wild Nothing', 'Gemini-rg-test')
			})
			.returning();

		await db
			.insert(nowPlaying)
			.values({
				actorId: artworkActorId,
				releaseId: rel.id,
				trackName: 'Chinatown',
				artistName: 'Wild Nothing',
				albumName: 'Gemini',
				coverUrl: null,
				visibility: 'public',
				expiresAt: new Date(Date.now() + 5 * 60_000)
			})
			.onConflictDoUpdate({
				target: nowPlaying.actorId,
				set: {
					releaseId: rel.id,
					trackName: 'Chinatown',
					artistName: 'Wild Nothing',
					albumName: 'Gemini',
					coverUrl: null,
					expiresAt: new Date(Date.now() + 5 * 60_000)
				}
			});

		const [rot] = await db
			.insert(rotationItems)
			.values({
				actorId: artworkActorId,
				artistName: 'Wild Nothing',
				albumName: 'Gemini',
				coverUrl: null,
				position: 0
			})
			.returning();

		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const url = requestUrl(input);
			if (url === `https://coverartarchive.org/release/${releaseMbid}`) {
				return Promise.resolve(new Response('Not Found', { status: 404 }));
			}
			if (url === `https://coverartarchive.org/release-group/${releaseMbid}`) {
				return Promise.resolve(new Response('Not Found', { status: 404 }));
			}
			if (
				url === `https://musicbrainz.org/ws/2/release/${releaseMbid}?inc=release-groups&fmt=json`
			) {
				return Promise.resolve(
					jsonResponse({
						id: releaseMbid,
						date: '2010-05-25',
						'release-group': { id: releaseGroupMbid, 'first-release-date': '2010-05-25' }
					})
				);
			}
			if (url === `https://coverartarchive.org/release-group/${releaseGroupMbid}`) {
				return Promise.resolve(
					jsonResponse({
						images: [
							{
								front: true,
								thumbnails: {
									500: 'http://coverartarchive.org/release/other/gemini-500.jpg'
								}
							}
						]
					})
				);
			}
			return Promise.resolve(new Response('Unexpected URL', { status: 404 }));
		});

		await resolveReleaseArtwork(rel.id);
		expect(fetchSpy).toHaveBeenCalled();

		const [updated] = await db.select().from(releases).where(eq(releases.id, rel.id)).limit(1);
		expect(updated.coverUrl).toBe('https://coverartarchive.org/release/other/gemini-500.jpg');
		expect(updated.releaseYear).toBe(2010);
		const meta = parseReleaseMetadata(updated.metadataJson);
		expect(meta.artworkResolverVersion).toBe(ARTWORK_RESOLVER_VERSION);
		expect(meta.artworkSource).toBe('caa-release-group');
		expect(meta.releaseGroupMbid).toBe(releaseGroupMbid);
		expect(meta.artworkNextRetryAt).toBeNull();

		const [updatedNp] = await db
			.select()
			.from(nowPlaying)
			.where(eq(nowPlaying.actorId, artworkActorId))
			.limit(1);
		expect(updatedNp.coverUrl).toBe('https://coverartarchive.org/release/other/gemini-500.jpg');

		const [updatedRot] = await db
			.select()
			.from(rotationItems)
			.where(eq(rotationItems.id, rot.id))
			.limit(1);
		expect(updatedRot.coverUrl).toBe('https://coverartarchive.org/release/other/gemini-500.jpg');
	});

	it('treats Deezer HTTP 200 quota errors as transient and falls back to iTunes Search API with 600x600 artwork', async () => {
		const [rel] = await db
			.insert(releases)
			.values({
				artistName: 'Beach Fossils',
				albumName: 'What A Pleasure (EP)',
				normalizedKey: normalizeAlbumKey('Beach Fossils', 'What A Pleasure (EP) itunes test')
			})
			.returning();

		vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const url = requestUrl(input);
			if (url.startsWith('https://musicbrainz.org/ws/2/release/')) {
				return Promise.resolve(jsonResponse({ releases: [] }));
			}
			if (url.startsWith('https://api.deezer.com/')) {
				// Deezer signals quota exceeded with HTTP 200 and error.code === 4
				return Promise.resolve(
					jsonResponse({
						error: { type: 'Exception', message: 'Quota limit exceeded', code: 4 }
					})
				);
			}
			if (url.startsWith('https://itunes.apple.com/search?')) {
				return Promise.resolve(
					jsonResponse({
						results: [
							{
								artistName: 'Various Artists',
								collectionName: 'What A Pleasure',
								artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/wrong/100x100bb.jpg'
							},
							{
								artistName: 'Beach Fossils',
								collectionName: 'What a Pleasure - EP',
								artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/bf-ep/100x100bb.jpg'
							}
						]
					})
				);
			}
			return Promise.resolve(new Response('Not Found', { status: 404 }));
		});

		await resolveReleaseArtwork(rel.id);

		const [updated] = await db.select().from(releases).where(eq(releases.id, rel.id)).limit(1);
		expect(updated.coverUrl).toBe('https://is1-ssl.mzstatic.com/image/thumb/bf-ep/600x600bb.jpg');
		const meta = parseReleaseMetadata(updated.metadataJson);
		expect(meta.artworkSource).toBe('itunes-album');
		expect(meta.artworkLastError).toBeNull();
	});

	it('falls back to Deezer track search for singles when album search returns no verified match', async () => {
		const [rel] = await db
			.insert(releases)
			.values({
				artistName: 'Day Wave',
				albumName: 'Gone',
				normalizedKey: normalizeAlbumKey('Day Wave', 'Gone single test')
			})
			.returning();

		vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const url = requestUrl(input);
			if (url.startsWith('https://musicbrainz.org/')) {
				return Promise.resolve(jsonResponse({ releases: [] }));
			}
			if (url.startsWith('https://api.deezer.com/search/album')) {
				return Promise.resolve(jsonResponse({ data: [] }));
			}
			if (url.startsWith('https://api.deezer.com/search/track')) {
				return Promise.resolve(
					jsonResponse({
						data: [
							{
								title: 'Gone',
								artist: { name: 'Day Wave' },
								album: {
									title: 'Gone',
									cover_big: 'https://cdn-images.dzcdn.net/images/cover/daywavegone/500x500.jpg'
								}
							}
						]
					})
				);
			}
			return Promise.resolve(new Response('Not Found', { status: 404 }));
		});

		await resolveReleaseArtwork(rel.id);

		const [updated] = await db.select().from(releases).where(eq(releases.id, rel.id)).limit(1);
		expect(updated.coverUrl).toBe(
			'https://cdn-images.dzcdn.net/images/cover/daywavegone/500x500.jpg'
		);
		expect(parseReleaseMetadata(updated.metadataJson).artworkSource).toBe('deezer-track');
	});

	it('uses short transient backoff when providers fail transiently vs longer backoff on clean misses, and re-checks legacy v1 rows', async () => {
		const legacyMiss = {
			coverUrl: null,
			artworkCheckedAt: new Date(Date.now() - 60_000),
			metadataJson: '{}'
		};
		expect(isReleaseArtworkEligible(legacyMiss)).toBe(true);

		const [transientRel] = await db
			.insert(releases)
			.values({
				artistName: 'Transient Band',
				albumName: 'Flaky Album',
				normalizedKey: normalizeAlbumKey('Transient Band', 'Flaky Album test')
			})
			.returning();

		vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const url = requestUrl(input);
			if (url.startsWith('https://api.deezer.com/')) {
				return Promise.resolve(
					jsonResponse({
						error: { type: 'Exception', message: 'Quota limit exceeded', code: 4 }
					})
				);
			}
			return Promise.resolve(new Response('Service Unavailable', { status: 503 }));
		});

		const beforeMs = Date.now();
		await resolveReleaseArtwork(transientRel.id);

		const [afterTransient] = await db
			.select()
			.from(releases)
			.where(eq(releases.id, transientRel.id))
			.limit(1);
		expect(afterTransient.coverUrl).toBeNull();
		const transientMeta = parseReleaseMetadata(afterTransient.metadataJson);
		expect(transientMeta.artworkLastError).toBe('transient');
		expect(transientMeta.artworkAttempts).toBe(1);
		expect(transientMeta.artworkNextRetryAt).toBeGreaterThanOrEqual(beforeMs + 14 * 60_000);
		expect(transientMeta.artworkNextRetryAt).toBeLessThanOrEqual(beforeMs + 20 * 60_000);
		expect(isReleaseArtworkEligible(afterTransient, beforeMs + 60_000)).toBe(false);
		expect(isReleaseArtworkEligible(afterTransient, beforeMs + 16 * 60_000)).toBe(true);

		// Clean not-found uses multi-day backoff
		const [cleanMissRel] = await db
			.insert(releases)
			.values({
				artistName: 'Obscure Band',
				albumName: 'Demo Tape 99',
				normalizedKey: normalizeAlbumKey('Obscure Band', 'Demo Tape 99 test')
			})
			.returning();

		vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
			Promise.resolve(jsonResponse({ releases: [], data: [], results: [] }))
		);

		const cleanBeforeMs = Date.now();
		await resolveReleaseArtwork(cleanMissRel.id);

		const [afterClean] = await db
			.select()
			.from(releases)
			.where(eq(releases.id, cleanMissRel.id))
			.limit(1);
		const cleanMeta = parseReleaseMetadata(afterClean.metadataJson);
		expect(cleanMeta.artworkLastError).toBe('not_found');
		expect(cleanMeta.artworkNextRetryAt).toBeGreaterThanOrEqual(
			cleanBeforeMs + 2 * 24 * 60 * 60 * 1000
		);
	});

	it('resolves track-only artwork via lookupTrackArtwork when album is empty', async () => {
		vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const url = requestUrl(input);
			if (url.startsWith('https://api.deezer.com/search/track')) {
				return Promise.resolve(
					jsonResponse({
						data: [
							{
								title: 'Bad Girlfriend',
								artist: { name: 'Theory of a Deadman' },
								album: {
									title: 'Scars & Souvenirs',
									cover_big: 'https://cdn-images.dzcdn.net/images/cover/scars/500x500.jpg'
								}
							}
						]
					})
				);
			}
			return Promise.resolve(jsonResponse({ results: [] }));
		});

		const cover = await lookupTrackArtwork('Theory Of A Deadman', 'Bad Girlfriend');
		expect(cover).toBe('https://cdn-images.dzcdn.net/images/cover/scars/500x500.jpg');
	});

	it('prioritizes high-play missing releases in runArtworkBackfillPass and respects queueMissingArtworkLookups cap', async () => {
		const [highPlayRel] = await db
			.insert(releases)
			.values({
				artistName: 'Mogwai',
				albumName: 'Hardcore Will Never Die, But You Will',
				normalizedKey: normalizeAlbumKey('Mogwai', 'Hardcore backfill test'),
				artworkCheckedAt: null
			})
			.returning();

		const [legacyCheckedRel] = await db
			.insert(releases)
			.values({
				artistName: 'Northlane',
				albumName: 'Anemoia',
				normalizedKey: normalizeAlbumKey('Northlane', 'Anemoia backfill test'),
				artworkCheckedAt: new Date(),
				metadataJson: '{}'
			})
			.returning();

		// Add 3 scrobbles to highPlayRel and 1 scrobble to legacyCheckedRel so Mogwai ranks first
		for (let i = 0; i < 3; i++) {
			await db.insert(scrobbles).values({
				actorId: artworkActorId,
				releaseId: highPlayRel.id,
				trackName: `Track ${i}`,
				artistName: 'Mogwai',
				albumName: 'Hardcore Will Never Die, But You Will',
				normalizedArtistKey: 'mogwai',
				normalizedTrackKey: `mogwai::track ${i} backfill`,
				listenedAt: new Date(Date.now() - i * 60_000),
				visibility: 'public',
				source: 'test'
			});
		}
		await db.insert(scrobbles).values({
			actorId: artworkActorId,
			releaseId: legacyCheckedRel.id,
			trackName: 'Anemoia Track',
			artistName: 'Northlane',
			albumName: 'Anemoia',
			normalizedArtistKey: 'northlane',
			normalizedTrackKey: 'northlane::anemoia track backfill',
			listenedAt: new Date(),
			visibility: 'public',
			source: 'test'
		});

		const resolveOrder: string[] = [];
		vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const url = requestUrl(input);
			if (url.startsWith('https://musicbrainz.org/')) {
				return Promise.resolve(jsonResponse({ releases: [] }));
			}
			if (url.startsWith('https://api.deezer.com/search/album')) {
				if (url.toLowerCase().includes('mogwai')) {
					resolveOrder.push('mogwai');
					return Promise.resolve(
						jsonResponse({
							data: [
								{
									title: 'Hardcore Will Never Die, But You Will',
									artist: { name: 'Mogwai' },
									cover_big: 'https://cdn-images.dzcdn.net/images/cover/mogwai/500x500.jpg'
								}
							]
						})
					);
				}
				if (url.toLowerCase().includes('northlane')) {
					resolveOrder.push('northlane');
					return Promise.resolve(
						jsonResponse({
							data: [
								{
									title: 'Anemoia',
									artist: { name: 'Northlane' },
									cover_big: 'https://cdn-images.dzcdn.net/images/cover/northlane/500x500.jpg'
								}
							]
						})
					);
				}
				return Promise.resolve(jsonResponse({ data: [] }));
			}
			return Promise.resolve(jsonResponse({ data: [], results: [] }));
		});

		const summary = await runArtworkBackfillPass({ limit: 10, actorId: artworkActorId });
		expect(summary.candidates).toBe(2);
		expect(summary.resolved).toBe(2);
		expect(resolveOrder).toEqual(['mogwai', 'northlane']);

		const [resolvedMogwai] = await db
			.select()
			.from(releases)
			.where(eq(releases.id, highPlayRel.id))
			.limit(1);
		const [resolvedNorthlane] = await db
			.select()
			.from(releases)
			.where(eq(releases.id, legacyCheckedRel.id))
			.limit(1);
		expect(resolvedMogwai.coverUrl).toBe(
			'https://cdn-images.dzcdn.net/images/cover/mogwai/500x500.jpg'
		);
		expect(resolvedNorthlane.coverUrl).toBe(
			'https://cdn-images.dzcdn.net/images/cover/northlane/500x500.jpg'
		);

		// Verify deduplication and maxCount cap on lazy trigger
		const queued = queueMissingArtworkLookups(['id-a', 'id-a', 'id-b', 'id-c'], 2);
		expect(queued).toBe(2);
		await new Promise((resolve) => setTimeout(resolve, 25));
	});

	it('falls back to releases.coverUrl for nowPlaying in getProfileStats', async () => {
		process.env.FEDISCROBBLE_DISABLE_ARTWORK_FETCH = '1';
		const [rel] = await db
			.insert(releases)
			.values({
				artistName: 'Björk',
				albumName: 'Biophilia',
				normalizedKey: normalizeAlbumKey('Björk', 'Biophilia np fallback test'),
				coverUrl: 'https://coverartarchive.org/release/biophilia/500.jpg'
			})
			.returning();

		await db
			.insert(nowPlaying)
			.values({
				actorId: artworkActorId,
				releaseId: rel.id,
				trackName: 'Crystalline',
				artistName: 'Björk',
				albumName: 'Biophilia',
				coverUrl: null,
				visibility: 'public',
				expiresAt: new Date(Date.now() + 5 * 60_000)
			})
			.onConflictDoUpdate({
				target: nowPlaying.actorId,
				set: {
					releaseId: rel.id,
					trackName: 'Crystalline',
					artistName: 'Björk',
					albumName: 'Biophilia',
					coverUrl: null,
					expiresAt: new Date(Date.now() + 5 * 60_000)
				}
			});

		const stats = await getProfileStats(artworkActorId, '7d');
		expect(stats.nowPlaying?.coverUrl).toBe(
			'https://coverartarchive.org/release/biophilia/500.jpg'
		);
	});
});

describe('waitMusicBrainzRateLimit AbortSignal support', () => {
	it('rejects promptly on an already-aborted signal without delaying later callers', async () => {
		setMusicBrainzRateLimitMsForTest(200);
		try {
			const controller = new AbortController();
			controller.abort();

			await expect(waitMusicBrainzRateLimit(controller.signal)).rejects.toThrow();

			// Subsequent caller should acquire immediately because the aborted caller did not take a slot
			const start = performance.now();
			await waitMusicBrainzRateLimit();
			expect(performance.now() - start).toBeLessThan(50);
		} finally {
			setMusicBrainzRateLimitMsForTest(0);
		}
	});

	it('releases queued and sleeping waiters immediately on abort without holding a slot', async () => {
		setMusicBrainzRateLimitMsForTest(220);
		try {
			// Slot 1 acquires immediately
			await waitMusicBrainzRateLimit();

			const start = performance.now();
			const abortedController = new AbortController();
			const waiter2 = waitMusicBrainzRateLimit(abortedController.signal);
			const waiter3 = waitMusicBrainzRateLimit();

			// Abort waiter2 while it is sleeping for its slot
			setTimeout(() => abortedController.abort(), 30);

			await expect(waiter2).rejects.toThrow();
			const abortElapsed = performance.now() - start;
			expect(abortElapsed).toBeLessThan(120);

			// waiter3 should complete after ~1 interval (220ms), NOT ~2 intervals (440ms)
			await waiter3;
			const waiter3Elapsed = performance.now() - start;
			expect(waiter3Elapsed).toBeGreaterThanOrEqual(190);
			expect(waiter3Elapsed).toBeLessThan(360);
		} finally {
			setMusicBrainzRateLimitMsForTest(0);
		}
	});
});
