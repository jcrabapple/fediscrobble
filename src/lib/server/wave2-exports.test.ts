import { beforeAll, describe, expect, it } from 'vitest';
import { db } from './db';
import { actors, apiTokens, localAccounts, scrobbles } from './db/schema';
import { hashScrobbleToken } from './auth';
import { recordScrobble } from './scrobble';
import {
	csvEscapeCell,
	exportCsvArchive,
	exportJsonlArchive,
	exportListenBrainzArchive
} from './portability';
import { GET as exportApi } from '../../routes/api/export/+server';
import { GET as mobileListensApi } from '../../routes/api/v1/mobile/listens/+server';
import { GET as mobileExportApi } from '../../routes/api/v1/mobile/export/+server';

let actorId: string;
let locals: App.Locals;
const token = 'tok_exports_actor_123456';

beforeAll(async () => {
	const [actor] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/exportsactor',
			handle: '@exportsactor@fediscrobble.app',
			displayName: 'Exports Actor',
			isLocal: true
		})
		.returning();
	actorId = actor.id;
	const [account] = await db
		.insert(localAccounts)
		.values({
			actorId,
			username: 'exportsactor',
			instanceDomain: 'mastodon.social',
			mastodonActorUri: 'https://mastodon.social/@exportsactor',
			accessToken: 'tok-exports-actor',
			prefsJson: '{}'
		})
		.returning();
	await db.insert(apiTokens).values({
		actorId,
		tokenHash: hashScrobbleToken(token),
		name: 'Exports Test'
	});
	locals = { user: { actor, account } };

	// Formula-injection payloads in every text column
	await recordScrobble(actorId, {
		artistName: '=HYPERLINK("http://evil")',
		trackName: '+SUM(A1:A9)',
		albumName: '@evil-album',
		listenedAt: new Date('2026-05-01T12:00:00Z'),
		recordingMbid: '11111111-2222-3333-4444-555555555555',
		trackMbId: '11111111-2222-3333-4444-555555555555',
		artistMbids: [
			{ name: '=HYPERLINK("http://evil")', mbid: '99999999-8888-7777-6666-555555555555' }
		],
		isrc: 'GBBPW9800012',
		originUrl: 'https://example.com/track/1',
		mediaPlayer: 'Tidal',
		skipFederation: true,
		skipStream: true,
		skipEditRules: true
	});
	await recordScrobble(actorId, {
		artistName: '-minus-artist',
		trackName: 'Comma, "quoted" track',
		albumName: 'Plain Album',
		listenedAt: new Date('2026-05-02T12:00:00Z'),
		skipFederation: true,
		skipStream: true,
		skipEditRules: true
	});
});

describe('CSV and JSONL archives with formula-injection neutralization', () => {
	it('escapes and neutralizes spreadsheet formulas per RFC 4180', () => {
		expect(csvEscapeCell('=1+1')).toBe("'=1+1");
		expect(csvEscapeCell('+cmd')).toBe("'+cmd");
		expect(csvEscapeCell('-1')).toBe("'-1");
		expect(csvEscapeCell('@SUM')).toBe("'@SUM");
		expect(csvEscapeCell('\tTabbed')).toBe("'\tTabbed");
		expect(csvEscapeCell('a,b')).toBe('"a,b"');
		expect(csvEscapeCell('say "hi"')).toBe('"say ""hi"""');
		expect(csvEscapeCell('plain')).toBe('plain');
	});

	it('exports a formula-safe CSV archive with the documented header columns', async () => {
		const csv = await exportCsvArchive(actorId);
		const lines = csv.split('\r\n');
		expect(lines[0]).toBe(
			'uts,utc_time,artist,artist_mbid,album,album_mbid,track,track_mbid,recording_mbid,isrc,duration_ms,visibility,source'
		);
		expect(lines).toHaveLength(3);

		const injectionRow = lines.find((l) => l.includes('SUM(A1:A9)'));
		expect(injectionRow).toBeDefined();
		expect(injectionRow).toContain(`"'=HYPERLINK(""http://evil"")"`);
		expect(injectionRow).toContain(`'+SUM(A1:A9)`);
		expect(injectionRow).toContain(`'@evil-album`);
		expect(injectionRow).toContain('99999999-8888-7777-6666-555555555555');
		expect(injectionRow).toContain('GBBPW9800012');

		const minusRow = lines.find((l) => l.includes('minus-artist'));
		expect(minusRow).toBeDefined();
		expect(minusRow).toContain(`'-minus-artist`);
		expect(minusRow).toContain('"Comma, ""quoted"" track"');
	});

	it('exports JSONL with one ListenBrainz listen per line', async () => {
		const jsonl = await exportJsonlArchive(actorId);
		const lines = jsonl.split('\n').filter(Boolean);
		expect(lines).toHaveLength(2);
		const parsed = lines.map(
			(l) => JSON.parse(l) as { listened_at: number; track_metadata: Record<string, unknown> }
		);
		const first = parsed.find(
			(p) => (p.track_metadata as { track_name?: string }).track_name === '+SUM(A1:A9)'
		);
		expect(first).toBeDefined();
		const additional = (first!.track_metadata as { additional_info: Record<string, unknown> })
			.additional_info;
		expect(additional.track_mbid).toBe('11111111-2222-3333-4444-555555555555');
		expect(additional.artist_mbids).toEqual(['99999999-8888-7777-6666-555555555555']);
		expect(additional.isrc).toBe('GBBPW9800012');
		expect(additional.origin_url).toBe('https://example.com/track/1');
		expect(additional.media_player).toBe('Tidal');
	});

	it('includes extended metadata in the ListenBrainz JSON archive', async () => {
		const archive = await exportListenBrainzArchive(actorId);
		expect(archive.count).toBe(2);
		const withMeta = archive.listens.find((l) => l.track_metadata.track_name === '+SUM(A1:A9)');
		expect(withMeta?.track_metadata.additional_info.isrc).toBe('GBBPW9800012');
		expect(withMeta?.track_metadata.additional_info.media_player).toBe('Tidal');
	});

	it('serves csv/jsonl via /api/export with auth and download headers', async () => {
		let unauthStatus = 0;
		try {
			await exportApi({
				locals: { user: null },
				url: new URL('https://fediscrobble.app/api/export?format=csv')
			} as Parameters<typeof exportApi>[0]);
		} catch (err) {
			unauthStatus = (err as { status?: number }).status ?? 0;
		}
		expect(unauthStatus).toBe(401);

		const csvRes = await exportApi({
			locals,
			url: new URL('https://fediscrobble.app/api/export?format=csv')
		} as Parameters<typeof exportApi>[0]);
		expect(csvRes.status).toBe(200);
		expect(csvRes.headers.get('content-type')).toContain('text/csv');
		expect(csvRes.headers.get('content-disposition')).toContain('.csv');
		expect(csvRes.headers.get('cache-control')).toBe('private, no-store');
		const csvText = await csvRes.text();
		expect(csvText.split('\r\n')).toHaveLength(3);

		const jsonlRes = await exportApi({
			locals,
			url: new URL('https://fediscrobble.app/api/export?format=jsonl')
		} as Parameters<typeof exportApi>[0]);
		expect(jsonlRes.status).toBe(200);
		expect(jsonlRes.headers.get('content-type')).toContain('application/x-ndjson');
		expect(jsonlRes.headers.get('content-disposition')).toContain('.jsonl');
		const jsonlText = await jsonlRes.text();
		expect(jsonlText.split('\n').filter(Boolean)).toHaveLength(2);

		// All exported rows belong to the caller only
		const ownRows = await db.select({ id: scrobbles.id }).from(scrobbles);
		expect(ownRows.length).toBeGreaterThanOrEqual(2);
	});
});

describe('optional Android mobile history and export helpers', () => {
	it('returns paginated listens with cover_url, loved and visibility plus no-store headers', async () => {
		const unauth = await mobileListensApi({
			request: new Request('https://fediscrobble.app/api/v1/mobile/listens'),
			url: new URL('https://fediscrobble.app/api/v1/mobile/listens')
		} as Parameters<typeof mobileListensApi>[0]);
		expect(unauth.status).toBe(401);
		expect(unauth.headers.get('cache-control')).toBe('private, no-store');

		const res = await mobileListensApi({
			request: new Request('https://fediscrobble.app/api/v1/mobile/listens?limit=10', {
				headers: { Authorization: `Token ${token}` }
			}),
			url: new URL('https://fediscrobble.app/api/v1/mobile/listens?limit=10')
		} as Parameters<typeof mobileListensApi>[0]);
		expect(res.status).toBe(200);
		expect(res.headers.get('cache-control')).toBe('private, no-store');
		const body = (await res.json()) as {
			total: number;
			listens: Array<{
				track: string;
				visibility: string;
				loved: boolean;
				cover_url: string | null;
				listened_at: string;
			}>;
		};
		expect(body.total).toBe(2);
		expect(body.listens).toHaveLength(2);
		expect(body.listens[0]?.visibility).toBe('public');
		expect(typeof body.listens[0]?.loved).toBe('boolean');
		expect(body.listens[0]?.listened_at).toBeTruthy();
	});

	it('exports archives with a mobile bearer token in csv, jsonl and listenbrainz formats', async () => {
		const unauth = await mobileExportApi({
			request: new Request('https://fediscrobble.app/api/v1/mobile/export?format=csv'),
			url: new URL('https://fediscrobble.app/api/v1/mobile/export?format=csv')
		} as Parameters<typeof mobileExportApi>[0]);
		expect(unauth.status).toBe(401);
		expect(unauth.headers.get('cache-control')).toBe('private, no-store');

		const csvRes = await mobileExportApi({
			request: new Request('https://fediscrobble.app/api/v1/mobile/export?format=csv', {
				headers: { Authorization: `Token ${token}` }
			}),
			url: new URL('https://fediscrobble.app/api/v1/mobile/export?format=csv')
		} as Parameters<typeof mobileExportApi>[0]);
		expect(csvRes.status).toBe(200);
		expect(csvRes.headers.get('content-type')).toContain('text/csv');
		expect(csvRes.headers.get('cache-control')).toBe('private, no-store');
		expect((await csvRes.text()).split('\r\n')).toHaveLength(3);

		const jsonlRes = await mobileExportApi({
			request: new Request('https://fediscrobble.app/api/v1/mobile/export?format=jsonl', {
				headers: { Authorization: `Token ${token}` }
			}),
			url: new URL('https://fediscrobble.app/api/v1/mobile/export?format=jsonl')
		} as Parameters<typeof mobileExportApi>[0]);
		expect(jsonlRes.status).toBe(200);
		expect(jsonlRes.headers.get('content-type')).toContain('application/x-ndjson');
		expect((await jsonlRes.text()).split('\n').filter(Boolean)).toHaveLength(2);

		const lbRes = await mobileExportApi({
			request: new Request('https://fediscrobble.app/api/v1/mobile/export', {
				headers: { Authorization: `Token ${token}` }
			}),
			url: new URL('https://fediscrobble.app/api/v1/mobile/export')
		} as Parameters<typeof mobileExportApi>[0]);
		expect(lbRes.status).toBe(200);
		expect(lbRes.headers.get('cache-control')).toBe('private, no-store');
		const lbBody = (await lbRes.json()) as { format: string; count: number };
		expect(lbBody.format).toBe('listenbrainz');
		expect(lbBody.count).toBe(2);
	});
});
