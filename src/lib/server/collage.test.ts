import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Resvg } from '@resvg/resvg-js';
import { db } from './db';
import { actors, localAccounts } from './db/schema';
import { buildCollageAltText, generateAlbumCollage } from './collage';
import { getIsoWeekKey, runWeeklyDigestPass, updateWeeklyDigestPrefs } from './scheduler';
import { recordScrobble } from './scrobble';
import { GET as getCollagePng } from '../../routes/api/v1/actors/[handle]/collage.png/+server';
import { POST as postCollage } from '../../routes/api/collage/post/+server';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

let collageActorId: string;

beforeAll(async () => {
	const [actor] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/collageuser',
			handle: '@collageuser@fediscrobble.app',
			displayName: 'Collage User',
			isLocal: true
		})
		.returning({ id: actors.id });

	collageActorId = actor.id;
	await db.insert(localAccounts).values({
		actorId: collageActorId,
		username: 'collageuser',
		instanceDomain: 'dmv.community',
		mastodonActorUri: 'https://dmv.community/@collageuser',
		accessToken: 'tok_collage'
	});

	const now = Date.now();
	await recordScrobble(collageActorId, {
		artistName: 'Deftones',
		trackName: 'Digital Bath',
		albumName: 'White Pony',
		listenedAt: new Date(now - 60_000 * 10),
		visibility: 'public',
		skipFederation: true
	});
	await recordScrobble(collageActorId, {
		artistName: 'Deftones',
		trackName: 'Change (In the House of Flies)',
		albumName: 'White Pony',
		listenedAt: new Date(now - 60_000 * 20),
		visibility: 'public',
		skipFederation: true
	});
	await recordScrobble(collageActorId, {
		artistName: 'Paramore',
		trackName: 'Hard Times',
		albumName: 'After Laughter',
		listenedAt: new Date(now - 60_000 * 30),
		visibility: 'unlisted',
		skipFederation: true
	});
	await recordScrobble(collageActorId, {
		artistName: 'Secret Band',
		trackName: 'Hidden Track',
		albumName: 'Private Vault',
		listenedAt: new Date(now - 60_000 * 40),
		visibility: 'followers',
		skipFederation: true
	});
});

describe('Satori/Resvg collage generator and weekly digest scheduler', () => {
	it('renders a valid 3x3 PNG collage with alt text excluding followers-only plays', async () => {
		const res = await generateAlbumCollage({
			actorId: collageActorId,
			size: 3,
			period: '7d',
			showLabels: true
		});

		expect(res.png.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);
		expect(res.png.byteLength).toBeGreaterThan(2000);
		expect(res.albums.map((a) => a.albumName)).toEqual(['White Pony', 'After Laughter']);
		expect(res.altText).toContain('Deftones - White Pony (2 plays)');
		expect(res.altText).toContain('Paramore - After Laughter (1 play)');
		expect(res.altText).not.toContain('Private Vault');

		// Public-only mode excludes unlisted albums so public collage posts never promote unlisted plays
		const pubOnly = await generateAlbumCollage({
			actorId: collageActorId,
			size: 3,
			period: '7d',
			showLabels: true,
			publicOnly: true
		});
		expect(pubOnly.albums.map((a) => a.albumName)).toEqual(['White Pony']);
		expect(pubOnly.altText).not.toContain('After Laughter');
	});

	it('renders a valid 5x5 PNG collage via CORS endpoint with X-Alt-Text', async () => {
		const url = new URL(
			'https://fediscrobble.app/api/v1/actors/collageuser/collage.png?size=5&period=7d&labels=0'
		);
		const res = await getCollagePng({
			params: { handle: 'collageuser' },
			url
		} as Parameters<typeof getCollagePng>[0]);

		expect(res.status).toBe(200);
		expect(res.headers.get('access-control-allow-origin')).toBe('*');
		expect(res.headers.get('content-type')).toBe('image/png');
		expect(res.headers.get('x-alt-text')).toContain('5x5 collage');
		const bytes = Buffer.from(await res.arrayBuffer());
		expect(bytes.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);
	});

	it('formats alt text cleanly when empty across all six periods', () => {
		expect(buildCollageAltText('@nobody@example.com', [], 3, '7d')).toContain('past 7 days');
		expect(buildCollageAltText('@nobody@example.com', [], 3, '30d')).toContain('past 30 days');
		expect(buildCollageAltText('@nobody@example.com', [], 3, '90d')).toContain('past 90 days');
		expect(buildCollageAltText('@nobody@example.com', [], 3, '180d')).toContain('past 180 days');
		expect(buildCollageAltText('@nobody@example.com', [], 3, '1y')).toContain('past year');
		expect(buildCollageAltText('@nobody@example.com', [], 3, 'all')).toContain('all time');
		expect(buildCollageAltText('@nobody@example.com', [], 3, '30d')).toContain(
			'no album plays recorded yet'
		);
	});

	it('supports 90d, 180d, and 1y periods on collage.png and POST /api/collage/post with 7d fallback', async () => {
		const dayMs = 24 * 60 * 60 * 1000;
		const now = Date.now();
		await recordScrobble(collageActorId, {
			artistName: 'Quarterly Band',
			trackName: 'Q1 Song',
			albumName: 'Quarterly LP',
			listenedAt: new Date(now - 60 * dayMs),
			visibility: 'public',
			skipFederation: true
		});
		await recordScrobble(collageActorId, {
			artistName: 'Yearly Band',
			trackName: 'Y1 Song',
			albumName: 'Yearly LP',
			listenedAt: new Date(now - 250 * dayMs),
			visibility: 'public',
			skipFederation: true
		});

		const png90d = await getCollagePng({
			params: { handle: 'collageuser' },
			url: new URL(
				'https://fediscrobble.app/api/v1/actors/collageuser/collage.png?size=3&period=90d'
			)
		} as Parameters<typeof getCollagePng>[0]);
		expect(png90d.status).toBe(200);
		expect(png90d.headers.get('x-alt-text')).toContain('past 90 days');
		expect(png90d.headers.get('x-alt-text')).toContain('Quarterly LP');
		expect(png90d.headers.get('x-alt-text')).not.toContain('Yearly LP');

		const png1y = await getCollagePng({
			params: { handle: 'collageuser' },
			url: new URL(
				'https://fediscrobble.app/api/v1/actors/collageuser/collage.png?size=3&period=1y'
			)
		} as Parameters<typeof getCollagePng>[0]);
		expect(png1y.status).toBe(200);
		expect(png1y.headers.get('x-alt-text')).toContain('past year');
		expect(png1y.headers.get('x-alt-text')).toContain('Yearly LP');

		const pngInvalid = await getCollagePng({
			params: { handle: 'collageuser' },
			url: new URL(
				'https://fediscrobble.app/api/v1/actors/collageuser/collage.png?size=3&period=invalid'
			)
		} as Parameters<typeof getCollagePng>[0]);
		expect(pngInvalid.status).toBe(200);
		expect(pngInvalid.headers.get('x-alt-text')).toContain('past 7 days');
		expect(pngInvalid.headers.get('x-alt-text')).not.toContain('Quarterly LP');

		const postRes = await postCollage({
			locals: {
				user: {
					actor: { id: collageActorId },
					account: {
						username: 'collageuser',
						instanceDomain: 'dmv.community',
						accessToken: ''
					}
				}
			},
			request: new Request('https://fediscrobble.app/api/collage/post', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ size: 3, period: '180d', showLabels: true })
			})
		} as Parameters<typeof postCollage>[0]);
		expect(postRes.status).toBe(200);
		const postBody = (await postRes.json()) as { altText: string; albumCount: number };
		expect(postBody.altText).toContain('past 180 days');
		expect(postBody.altText).toContain('Quarterly LP');
		expect(postBody.altText).not.toContain('Yearly LP');
	});

	it('runs scheduled weekly digest once per ISO week for opt-in accounts', async () => {
		await updateWeeklyDigestPrefs(collageActorId, {
			enabled: true,
			size: 3,
			postToMastodon: false,
			dayOfWeekUtc: 0,
			hourUtc: 18,
			lastDigestIsoWeek: null
		});

		// Monday 10:00 UTC -> not scheduled window -> skipped
		const monday = new Date('2026-12-07T10:00:00Z');
		const skipRun = await runWeeklyDigestPass({ now: monday });
		expect(skipRun.published).toBe(0);

		// Sunday 19:00 UTC -> scheduled window -> published once
		const sunday = new Date('2026-12-13T19:00:00Z');
		expect(getIsoWeekKey(sunday)).toBe('2026-W50');

		const firstRun = await runWeeklyDigestPass({ now: sunday });
		expect(firstRun.published).toBeGreaterThanOrEqual(1);

		// Running again in the same ISO week does not double-publish
		const secondRun = await runWeeklyDigestPass({ now: new Date('2026-12-13T20:00:00Z') });
		expect(secondRun.published).toBe(0);
	});

	it('shares one async font load across concurrent cold-start renders and recovers from transient read errors', async () => {
		const actualFs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');

		// 1. Concurrent cold-start renders share a single 8-file font load
		const readFileMock = vi.fn(async (...args: Parameters<typeof actualFs.readFile>) => {
			await new Promise((resolve) => setTimeout(resolve, 10));
			return actualFs.readFile(...args);
		});

		try {
			vi.resetModules();
			vi.doMock('node:fs/promises', () => ({
				...actualFs,
				readFile: readFileMock
			}));

			const freshCollage = await import('./collage');
			const [res3, res4] = await Promise.all([
				freshCollage.generateAlbumCollage({
					actorId: collageActorId,
					size: 3,
					period: '7d',
					showLabels: true
				}),
				freshCollage.generateAlbumCollage({
					actorId: collageActorId,
					size: 4,
					period: '7d',
					showLabels: true
				})
			]);

			expect(res3.png.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);
			expect(res4.png.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);
			expect(readFileMock).toHaveBeenCalledTimes(8);
		} finally {
			vi.doUnmock('node:fs/promises');
			vi.resetModules();
		}

		// 2. Transient read error does not poison the cached font promise
		let shouldFail = true;
		const flakyReadFile = vi.fn(async (...args: Parameters<typeof actualFs.readFile>) => {
			if (shouldFail) {
				throw new Error('transient EIO');
			}
			return actualFs.readFile(...args);
		});

		try {
			vi.resetModules();
			vi.doMock('node:fs/promises', () => ({
				...actualFs,
				readFile: flakyReadFile
			}));

			const freshCollage = await import('./collage');
			await expect(
				freshCollage.generateAlbumCollage({
					actorId: collageActorId,
					size: 3,
					period: '7d',
					showLabels: true
				})
			).rejects.toThrow('transient EIO');

			shouldFail = false;
			flakyReadFile.mockClear();

			const recovered = await freshCollage.generateAlbumCollage({
				actorId: collageActorId,
				size: 3,
				period: '7d',
				showLabels: true
			});
			expect(recovered.png.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);
			expect(flakyReadFile).toHaveBeenCalledTimes(8);
		} finally {
			vi.doUnmock('node:fs/promises');
			vi.resetModules();
		}
	});

	it('produces PNG bytes identical to synchronous Resvg rendering', async () => {
		const actualResvg = await vi.importActual<typeof import('@resvg/resvg-js')>('@resvg/resvg-js');
		let capturedSvg: string | Buffer | null = null;
		let capturedOptions: Parameters<typeof actualResvg.renderAsync>[1];

		try {
			vi.resetModules();
			vi.doMock('@resvg/resvg-js', () => ({
				...actualResvg,
				renderAsync: vi.fn(
					(
						svg: Parameters<typeof actualResvg.renderAsync>[0],
						options?: Parameters<typeof actualResvg.renderAsync>[1],
						signal?: Parameters<typeof actualResvg.renderAsync>[2]
					) => {
						capturedSvg = svg;
						capturedOptions = options;
						return actualResvg.renderAsync(svg, options, signal);
					}
				)
			}));

			const freshCollage = await import('./collage');
			const asyncResult = await freshCollage.generateAlbumCollage({
				actorId: collageActorId,
				size: 3,
				period: '7d',
				showLabels: true
			});

			expect(capturedSvg).not.toBeNull();
			const syncPng = Buffer.from(new Resvg(capturedSvg!, capturedOptions).render().asPng());
			expect(asyncResult.png.equals(syncPng)).toBe(true);
		} finally {
			vi.doUnmock('@resvg/resvg-js');
			vi.resetModules();
		}
	});
});
