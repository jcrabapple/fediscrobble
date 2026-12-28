import { beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from './db';
import {
	actors,
	apFollows,
	editRules,
	localAccounts,
	obsessions,
	rotationItems,
	trackFeedback,
	userTags
} from './db/schema';
import { recordScrobble } from './scrobble';
import { parseImportArchive } from '#lib/import-parsers';
import { GET as exportArchive } from '../../routes/api/export/+server';
import { POST as exportListenBrainz } from '../../routes/api/export/listenbrainz/+server';

let userActor: typeof actors.$inferSelect;
let userAccount: typeof localAccounts.$inferSelect;
let otherActor: typeof actors.$inferSelect;
let followedActor: typeof actors.$inferSelect;

beforeAll(async () => {
	const [actor] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/exportfull',
			handle: '@exportfull@fediscrobble.app',
			displayName: 'Full Export Listener',
			summary: 'Loves vinyl and open protocols',
			isLocal: true,
			rsaPrivateKeyJwk: '{"kty":"RSA","d":"super-secret-private-key"}'
		})
		.returning();
	userActor = actor;

	const [account] = await db
		.insert(localAccounts)
		.values({
			actorId: actor.id,
			username: 'exportfull',
			instanceDomain: 'mastodon.social',
			mastodonActorUri: 'https://mastodon.social/@exportfull',
			accessToken: 'secret-mastodon-access-token',
			scrobbleTokenHash: 'secret-token-hash',
			defaultVisibility: 'public'
		})
		.returning();
	userAccount = account;

	const [other] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/otherprivate',
			handle: '@otherprivate@fediscrobble.app',
			displayName: 'Other User',
			isLocal: true
		})
		.returning();
	otherActor = other;

	const [followed] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/followedpal',
			handle: '@followedpal@fediscrobble.app',
			displayName: 'Followed Pal',
			isLocal: true
		})
		.returning();
	followedActor = followed;

	// Seed 3 scrobbles for userActor: 2 public/unlisted + 1 followers-only
	await recordScrobble(userActor.id, {
		artistName: 'Alvvays',
		trackName: 'Pharmacist',
		albumName: 'Blue Rev',
		albumArtist: 'Alvvays',
		durationMs: 124_000,
		releaseMbid: 'aaaaaaaa-1111-2222-3333-bbbbbbbbbbbb',
		recordingMbid: 'cccccccc-1111-2222-3333-dddddddddddd',
		isrc: 'USPV22200001',
		mediaPlayer: 'Strawberry',
		visibility: 'public',
		listenedAt: new Date('2026-06-01T10:00:00Z'),
		skipFederation: true,
		skipStream: true,
		skipEditRules: true
	});

	await recordScrobble(userActor.id, {
		artistName: '=HYPERLINK("https://evil.example")',
		trackName: '+SUM(A1:A5)',
		albumName: '@FormulaAlbum',
		durationMs: 205_000,
		visibility: 'unlisted',
		listenedAt: new Date('2026-06-02T10:00:00Z'),
		skipFederation: true,
		skipStream: true,
		skipEditRules: true
	});

	await recordScrobble(userActor.id, {
		artistName: 'Secret Band',
		trackName: 'Followers Only Demo',
		albumName: 'Private Tape',
		visibility: 'followers',
		listenedAt: new Date('2026-06-03T10:00:00Z'),
		skipFederation: true,
		skipStream: true,
		skipEditRules: true
	});

	// Seed another actor's scrobble to verify strict actor scoping
	await recordScrobble(otherActor.id, {
		artistName: 'Not Yours Artist',
		trackName: 'Not Yours Track',
		albumName: 'Not Yours Album',
		visibility: 'public',
		listenedAt: new Date('2026-06-04T10:00:00Z'),
		skipFederation: true,
		skipStream: true,
		skipEditRules: true
	});

	// Seed loved & hated feedback
	await db.insert(trackFeedback).values([
		{
			actorId: userActor.id,
			normalizedTrackKey: 'alvvays::pharmacist',
			trackName: 'Pharmacist',
			artistName: 'Alvvays',
			albumName: 'Blue Rev',
			recordingMsid: 'msid-1',
			recordingMbid: 'cccccccc-1111-2222-3333-dddddddddddd',
			score: 1,
			visibility: 'public'
		},
		{
			actorId: userActor.id,
			normalizedTrackKey: 'skip::song',
			trackName: 'Skip Song',
			artistName: 'Skip Artist',
			albumName: '',
			recordingMsid: 'msid-2',
			score: -1,
			visibility: 'followers'
		}
	]);

	// Seed tag, rotation, obsession, edit rule, follow
	await db.insert(userTags).values({
		actorId: userActor.id,
		entityType: 'artist',
		normalizedEntityKey: 'alvvays',
		entityArtistName: 'Alvvays',
		entityName: 'Alvvays',
		tag: 'shoegaze',
		normalizedTag: 'shoegaze',
		visibility: 'public'
	});

	await db.insert(rotationItems).values({
		actorId: userActor.id,
		artistName: 'Alvvays',
		albumName: 'Blue Rev',
		note: 'No skips',
		position: 0
	});

	await db.insert(obsessions).values({
		actorId: userActor.id,
		artistName: 'Alvvays',
		trackName: 'Pharmacist',
		albumName: 'Blue Rev',
		normalizedTrackKey: 'alvvays::pharmacist',
		reason: 'Opening guitar wall',
		visibility: 'public',
		startedAt: new Date('2026-06-01T12:00:00Z'),
		expiresAt: new Date('2026-06-08T12:00:00Z')
	});

	await db.insert(editRules).values({
		actorId: userActor.id,
		kind: 'regex',
		name: 'Strip Remaster',
		regexPattern: '\\s*\\(Remastered\\)$',
		regexFlags: 'i',
		regexFieldsJson: '["track","album"]',
		replaceTrack: ''
	});

	await db.insert(apFollows).values({
		followerActorId: userActor.id,
		targetActorId: followedActor.id,
		state: 'accepted'
	});
});

describe('Last.fm CSV and Complete Portable Takeout exports', () => {
	it('exports a formula-safe Last.fm CSV that round-trips cleanly through the importer', async () => {
		const res = await exportArchive({
			locals: { user: { actor: userActor, account: userAccount } },
			url: new URL('https://fediscrobble.app/api/export?format=lastfm-csv')
		} as Parameters<typeof exportArchive>[0]);

		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toContain('text/csv');
		expect(res.headers.get('content-disposition')).toContain('lastfm');
		expect(res.headers.get('cache-control')).toBe('private, no-store');

		const csvText = await res.text();
		const lines = csvText.split('\r\n');
		expect(lines[0]).toBe('artist,album,track,timestamp,album_artist,duration');
		expect(lines).toHaveLength(4); // header + 3 user scrobbles (not otherActor's)
		expect(csvText).not.toContain('Not Yours Track');

		const alvvaysRow = lines.find((l) => l.includes('Pharmacist'));
		expect(alvvaysRow).toBe('Alvvays,Blue Rev,Pharmacist,2026-06-01T10:00:00Z,Alvvays,124');

		const formulaRow = lines.find((l) => l.includes('SUM(A1:A5)'));
		expect(formulaRow).toContain(`"'=HYPERLINK(""https://evil.example"")"`);
		expect(formulaRow).toContain(`'+SUM(A1:A5)`);
		expect(formulaRow).toContain(`'@FormulaAlbum`);

		// Verify round-trip compatibility with FediScrobble's CSV importer
		const parsed = parseImportArchive(csvText, 'auto', 'fediscrobble-exportfull-lastfm.csv');
		expect(parsed.format).toBe('lastfm-csv');
		expect(parsed.listens).toHaveLength(3);
		expect(parsed.skipped).toBe(0);
	});

	it('exports a complete platform-agnostic Takeout JSON without leaking secrets or other actors', async () => {
		const res = await exportArchive({
			locals: { user: { actor: userActor, account: userAccount } },
			url: new URL('https://fediscrobble.app/api/export?format=takeout')
		} as Parameters<typeof exportArchive>[0]);

		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toContain('application/json');
		expect(res.headers.get('content-disposition')).toContain('takeout');
		expect(res.headers.get('cache-control')).toBe('private, no-store');

		const rawText = await res.text();
		expect(rawText).not.toContain('secret-mastodon-access-token');
		expect(rawText).not.toContain('secret-token-hash');
		expect(rawText).not.toContain('super-secret-private-key');
		expect(rawText).not.toContain('Not Yours Track');

		const archive = JSON.parse(rawText) as {
			format: string;
			schema_version: string;
			profile: { username: string; handle: string };
			counts: Record<string, number>;
			scrobbles: Array<{
				artist: string;
				track: string;
				isrc: string | null;
				musicbrainz: { release_mbid: string | null; recording_mbid: string | null };
			}>;
			feedback: Array<{ sentiment: string; track: string }>;
			tags: Array<{ tag: string }>;
			rotation: Array<{ album: string; note: string }>;
			obsessions: Array<{ track: string; reason: string }>;
			edit_rules: Array<{ name: string; regex: { fields: string[] } }>;
			following: Array<{ handle: string }>;
		};

		expect(archive.format).toBe('fediscrobble-portable');
		expect(archive.schema_version).toBe('1.0');
		expect(archive.profile.username).toBe('exportfull');
		expect(archive.counts).toEqual({
			scrobbles: 3,
			loved_tracks: 1,
			hated_tracks: 1,
			tags: 1,
			rotation_items: 1,
			obsessions: 1,
			edit_rules: 1,
			following: 1
		});

		const alvvays = archive.scrobbles.find((s) => s.track === 'Pharmacist');
		expect(alvvays?.isrc).toBe('USPV22200001');
		expect(alvvays?.musicbrainz.release_mbid).toBe('aaaaaaaa-1111-2222-3333-bbbbbbbbbbbb');
		expect(alvvays?.musicbrainz.recording_mbid).toBe('cccccccc-1111-2222-3333-dddddddddddd');

		expect(archive.feedback.map((f) => `${f.sentiment}:${f.track}`)).toEqual(
			expect.arrayContaining(['loved:Pharmacist', 'hated:Skip Song'])
		);
		expect(archive.tags[0]?.tag).toBe('shoegaze');
		expect(archive.rotation[0]?.note).toBe('No skips');
		expect(archive.obsessions[0]?.reason).toBe('Opening guitar wall');
		expect(archive.edit_rules[0]?.name).toBe('Strip Remaster');
		expect(archive.edit_rules[0]?.regex.fields).toEqual(['track', 'album']);
		expect(archive.following[0]?.handle).toBe('@followedpal@fediscrobble.app');

		// Round-trip takeout archive through FediScrobble's importer
		const parsed = parseImportArchive(rawText, 'auto', 'fediscrobble-exportfull-takeout.json');
		expect(parsed.format).toBe('fediscrobble-portable');
		expect(parsed.listens).toHaveLength(3);
		expect(parsed.skipped).toBe(0);
		expect(parsed.issues).toHaveLength(0);
		const parsedAlvvays = parsed.listens.find((l) => l.trackName === 'Pharmacist');
		expect(parsedAlvvays?.releaseMbid).toBe('aaaaaaaa-1111-2222-3333-bbbbbbbbbbbb');
		expect(parsedAlvvays?.recordingMbid).toBe('cccccccc-1111-2222-3333-dddddddddddd');
	});
});

describe('Direct ListenBrainz push API (/api/export/listenbrainz)', () => {
	it('requires authentication and validates token and server URL against SSRF', async () => {
		let unauthStatus = 0;
		try {
			await exportListenBrainz({
				locals: { user: null },
				request: new Request('https://fediscrobble.app/api/export/listenbrainz', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ token: 'lb-tok' })
				})
			} as Parameters<typeof exportListenBrainz>[0]);
		} catch (err) {
			unauthStatus = (err as { status?: number }).status ?? 0;
		}
		expect(unauthStatus).toBe(401);

		const missingTokenRes = await exportListenBrainz({
			locals: { user: { actor: userActor, account: userAccount } },
			request: new Request('https://fediscrobble.app/api/export/listenbrainz', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ token: '   ' })
			})
		} as Parameters<typeof exportListenBrainz>[0]);
		expect(missingTokenRes.status).toBe(400);
		expect(missingTokenRes.headers.get('cache-control')).toBe('private, no-store');

		for (const badUrl of [
			'http://127.0.0.1:8080',
			'http://localhost:3000',
			'http://169.254.169.254/latest/meta-data',
			'https://api.listenbrainz.org?foo=bar'
		]) {
			const res = await exportListenBrainz({
				locals: { user: { actor: userActor, account: userAccount } },
				request: new Request('https://fediscrobble.app/api/export/listenbrainz', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ token: 'lb-tok', serverUrl: badUrl })
				})
			} as Parameters<typeof exportListenBrainz>[0]);
			expect(res.status).toBe(400);
		}
	});

	it('respects followers-only filter, paginates oldest-first batches, and surfaces auth/rate-limit errors', async () => {
		const submittedPayloads: Array<{
			listen_type: string;
			payload: Array<{ listened_at: number; track_metadata: { track_name: string } }>;
		}> = [];

		let mode: 'ok' | 'invalid-token' | 'rate-limit' = 'ok';
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
			const urlStr =
				typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

			if (urlStr.endsWith('/1/validate-token')) {
				if (mode === 'invalid-token') {
					return Promise.resolve(
						new Response(JSON.stringify({ valid: false, message: 'Token invalid' }), {
							status: 200,
							headers: { 'Content-Type': 'application/json' }
						})
					);
				}
				return Promise.resolve(
					new Response(JSON.stringify({ valid: true, user_name: 'lb_alice' }), {
						status: 200,
						headers: { 'Content-Type': 'application/json' }
					})
				);
			}

			if (urlStr.endsWith('/1/submit-listens')) {
				if (mode === 'rate-limit') {
					return Promise.resolve(
						new Response(JSON.stringify({ error: 'Rate limit exceeded' }), {
							status: 429,
							headers: { 'Retry-After': '7' }
						})
					);
				}
				const rawBody = typeof init?.body === 'string' ? init.body : '{}';
				const parsed = JSON.parse(rawBody) as (typeof submittedPayloads)[number];
				submittedPayloads.push(parsed);
				return Promise.resolve(
					new Response(JSON.stringify({ status: 'ok' }), {
						status: 200,
						headers: {
							'Content-Type': 'application/json',
							'X-RateLimit-Remaining': '9',
							'X-RateLimit-Reset-In': '2'
						}
					})
				);
			}

			return Promise.reject(new Error(`Unexpected fetch URL: ${urlStr}`));
		});

		try {
			// Default includeFollowersOnly=false excludes the 1 followers-only play (2 total)
			const publicRes = await exportListenBrainz({
				locals: { user: { actor: userActor, account: userAccount } },
				request: new Request('https://fediscrobble.app/api/export/listenbrainz', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						token: 'lb-valid-token',
						includeFollowersOnly: false,
						batchSize: 10
					})
				})
			} as Parameters<typeof exportListenBrainz>[0]);

			expect(publicRes.status).toBe(200);
			expect(publicRes.headers.get('cache-control')).toBe('private, no-store');
			expect(await publicRes.json()).toMatchObject({
				status: 'ok',
				submitted: 2,
				total: 2,
				offset: 0,
				nextOffset: 2,
				hasMore: false,
				targetUser: 'lb_alice',
				serverUrl: 'https://api.listenbrainz.org',
				rateLimitRemaining: 9,
				rateLimitResetIn: 2
			});
			expect(submittedPayloads[0]?.listen_type).toBe('import');
			expect(submittedPayloads[0]?.payload.map((p) => p.track_metadata.track_name)).toEqual([
				'Pharmacist',
				'+SUM(A1:A5)'
			]);

			// includeFollowersOnly=true with batchSize=2 paginates across 2 requests (3 plays total)
			submittedPayloads.length = 0;
			const batch1Res = await exportListenBrainz({
				locals: { user: { actor: userActor, account: userAccount } },
				request: new Request('https://fediscrobble.app/api/export/listenbrainz', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						token: 'lb-valid-token',
						includeFollowersOnly: true,
						offset: 0,
						batchSize: 2
					})
				})
			} as Parameters<typeof exportListenBrainz>[0]);

			expect(batch1Res.status).toBe(200);
			const batch1Body = (await batch1Res.json()) as {
				submitted: number;
				total: number;
				nextOffset: number;
				hasMore: boolean;
			};
			expect(batch1Body).toMatchObject({
				submitted: 2,
				total: 3,
				nextOffset: 2,
				hasMore: true
			});

			const batch2Res = await exportListenBrainz({
				locals: { user: { actor: userActor, account: userAccount } },
				request: new Request('https://fediscrobble.app/api/export/listenbrainz', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						token: 'lb-valid-token',
						includeFollowersOnly: true,
						offset: batch1Body.nextOffset,
						batchSize: 2
					})
				})
			} as Parameters<typeof exportListenBrainz>[0]);

			expect(batch2Res.status).toBe(200);
			expect(await batch2Res.json()).toMatchObject({
				submitted: 1,
				total: 3,
				nextOffset: 3,
				hasMore: false
			});
			expect(submittedPayloads[1]?.payload.map((p) => p.track_metadata.track_name)).toEqual([
				'Followers Only Demo'
			]);

			// Invalid token returns 401
			mode = 'invalid-token';
			const invalidRes = await exportListenBrainz({
				locals: { user: { actor: userActor, account: userAccount } },
				request: new Request('https://fediscrobble.app/api/export/listenbrainz', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ token: 'bad-token' })
				})
			} as Parameters<typeof exportListenBrainz>[0]);
			expect(invalidRes.status).toBe(401);

			// Rate limit returns 429 with Retry-After
			mode = 'rate-limit';
			const rateRes = await exportListenBrainz({
				locals: { user: { actor: userActor, account: userAccount } },
				request: new Request('https://fediscrobble.app/api/export/listenbrainz', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ token: 'lb-valid-token' })
				})
			} as Parameters<typeof exportListenBrainz>[0]);
			expect(rateRes.status).toBe(429);
			expect(rateRes.headers.get('retry-after')).toBe('7');
		} finally {
			fetchSpy.mockRestore();
		}
	});
});
