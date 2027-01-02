import { describe, expect, it } from 'vitest';
import {
	buildImportBatches,
	detectImportFormat,
	parseImportArchive,
	parseLastFmCsvDetailed,
	parseListenBrainzArchive,
	parseMalojaArchive,
	parsePanoScrobblerArchive,
	parseSpotifyArchive
} from './import-parsers';

describe('multi-format archive parsers', () => {
	it('parses Last.fm CSV and reports malformed rows with reasons', () => {
		const csv = [
			'artist,album,track,date',
			'"Radiohead","In Rainbows","Reckoner","01 Dec 2026 15:20"',
			'"","Missing Artist","Track","01 Dec 2026 15:25"',
			'"Radiohead","In Rainbows","Nude","not-a-date"'
		].join('\n');

		const res = parseLastFmCsvDetailed(csv, 'lastfm.csv');
		expect(res.format).toBe('lastfm-csv');
		expect(res.listens).toHaveLength(1);
		expect(res.listens[0]).toMatchObject({
			artistName: 'Radiohead',
			albumName: 'In Rainbows',
			trackName: 'Reckoner'
		});
		expect(res.skipped).toBe(2);
		expect(res.issues).toEqual([
			{ row: 3, reason: 'Missing artist name', fileName: 'lastfm.csv' },
			{ row: 4, reason: 'Missing or invalid timestamp', fileName: 'lastfm.csv' }
		]);
	});

	it('auto-detects and parses ListenBrainz JSON and JSONL archives', () => {
		const lbJson = JSON.stringify({
			format: 'listenbrainz',
			version: '1',
			listens: [
				{
					listened_at: 1796141400,
					track_metadata: {
						artist_name: 'Phoebe Bridgers',
						track_name: 'Kyoto',
						release_name: 'Punisher',
						additional_info: {
							duration_ms: 184000,
							release_mbid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
							recording_mbid: '11111111-2222-3333-4444-555555555555'
						}
					}
				}
			]
		});

		expect(detectImportFormat(lbJson, 'export.json')).toBe('listenbrainz');
		const parsedJson = parseImportArchive(lbJson, 'auto', 'export.json');
		expect(parsedJson.format).toBe('listenbrainz');
		expect(parsedJson.skipped).toBe(0);
		expect(parsedJson.listens).toHaveLength(1);
		expect(parsedJson.listens[0]).toMatchObject({
			artistName: 'Phoebe Bridgers',
			trackName: 'Kyoto',
			albumName: 'Punisher',
			durationMs: 184000,
			releaseMbid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
			recordingMbid: '11111111-2222-3333-4444-555555555555'
		});

		const lbJsonl = [
			JSON.stringify({
				listened_at: 1796142000,
				track_metadata: {
					artist_name: 'Alvvays',
					track_name: 'Pharmacist',
					release_name: 'Blue Rev',
					additional_info: { duration: 124 }
				}
			}),
			'{malformed json line',
			JSON.stringify({
				listened_at: 1796142500,
				track_metadata: { artist_name: '', track_name: 'Missing Artist' }
			})
		].join('\n');

		expect(detectImportFormat(lbJsonl, 'listens.jsonl')).toBe('listenbrainz');
		const parsedJsonl = parseListenBrainzArchive(lbJsonl, 'listens.jsonl');
		expect(parsedJsonl.listens).toHaveLength(1);
		expect(parsedJsonl.listens[0]).toMatchObject({
			artistName: 'Alvvays',
			trackName: 'Pharmacist',
			albumName: 'Blue Rev',
			durationMs: 124000
		});
		expect(parsedJsonl.skipped).toBe(2);
		expect(parsedJsonl.issues).toHaveLength(2);
	});

	it('auto-detects and parses Spotify Extended Streaming History and skips podcasts', () => {
		const spotifyJson = JSON.stringify([
			{
				ts: '2024-06-15T18:22:10Z',
				ms_played: 214532,
				master_metadata_track_name: 'Weird Fishes/Arpeggi',
				master_metadata_album_artist_name: 'Radiohead',
				master_metadata_album_album_name: 'In Rainbows'
			},
			{
				ts: '2024-06-15T19:00:00Z',
				ms_played: 1800000,
				master_metadata_track_name: null,
				master_metadata_album_artist_name: null,
				episode_name: 'Episode 42',
				episode_show_name: 'Tech Podcast'
			}
		]);

		expect(detectImportFormat(spotifyJson, 'Streaming_History_Audio_2024_0.json')).toBe('spotify');
		const parsed = parseSpotifyArchive(spotifyJson, 'Streaming_History_Audio_2024_0.json');
		expect(parsed.listens).toHaveLength(1);
		expect(parsed.listens[0]).toEqual({
			artistName: 'Radiohead',
			trackName: 'Weird Fishes/Arpeggi',
			albumName: 'In Rainbows',
			listenedAt: '2024-06-15T18:22:10.000Z',
			durationMs: null,
			releaseMbid: null,
			recordingMbid: null
		});
		expect(parsed.skipped).toBe(1);
		expect(parsed.issues[0]?.reason).toContain('podcast/audiobook');

		const withShort = JSON.stringify([
			{
				ts: '2024-06-15T18:22:10Z',
				ms_played: 12000,
				master_metadata_track_name: 'Skipped Intro',
				master_metadata_album_artist_name: 'Radiohead',
				master_metadata_album_album_name: 'In Rainbows'
			},
			{
				endTime: '2024-06-15 18:25',
				msPlayed: 29999,
				artistName: 'Radiohead',
				trackName: 'Skipped Account Data'
			},
			{
				endTime: '2024-06-15 18:30',
				msPlayed: 30000,
				artistName: 'Radiohead',
				trackName: 'Kept Play'
			}
		]);
		const parsedShort = parseSpotifyArchive(withShort, 'short.json');
		expect(parsedShort.listens.map((l) => l.trackName)).toEqual(['Kept Play']);
		expect(parsedShort.listens[0]?.durationMs).toBeNull();
		expect(parsedShort.skipped).toBe(2);
	});

	it('prefers recording_mbid over track_mbid and parses extended CSV columns', () => {
		const csv = [
			'artist,album_artist,album,track,uts,duration,track_mbid,recording_mbid,isrc,visibility',
			'Artist A,Various Artists,Comp,Song A,1796141400,195,11111111-1111-4111-8111-111111111111,22222222-2222-4222-8222-222222222222,USRC17607839,unlisted'
		].join('\n');
		const parsed = parseLastFmCsvDetailed(csv, 'extended.csv');
		expect(parsed.listens).toHaveLength(1);
		expect(parsed.listens[0]).toMatchObject({
			artistName: 'Artist A',
			albumArtist: 'Various Artists',
			durationMs: 195000,
			trackMbId: '11111111-1111-4111-8111-111111111111',
			recordingMbid: '22222222-2222-4222-8222-222222222222',
			isrc: 'USRC17607839',
			visibility: 'unlisted'
		});
	});

	it('auto-detects and parses PanoScrobbler JSONL exports', () => {
		const panoJsonl = [
			JSON.stringify({
				time_human: '2024-03-12 10:15:00',
				time: 1710238500,
				artist: 'Japanese Breakfast',
				album: 'Jubilee',
				track: 'Be Sweet',
				duration: 195000,
				media_player: 'com.spotify.music'
			}),
			JSON.stringify({
				time: 1710239000,
				artist: 'Japanese Breakfast',
				track: ''
			})
		].join('\n');

		expect(detectImportFormat(panoJsonl, 'pano_scrobbler_export.jsonl')).toBe('panoscrobbler');
		const parsed = parsePanoScrobblerArchive(panoJsonl, 'pano_scrobbler_export.jsonl');
		expect(parsed.listens).toHaveLength(1);
		expect(parsed.listens[0]).toMatchObject({
			artistName: 'Japanese Breakfast',
			albumName: 'Jubilee',
			trackName: 'Be Sweet',
			durationMs: 195000
		});
		expect(parsed.skipped).toBe(1);
		expect(parsed.issues[0]?.reason).toBe('Missing track field');
	});

	it('auto-detects and parses Maloja JSON exports', () => {
		const malojaJson = JSON.stringify({
			maloja: { version: [3, 2, 0] },
			scrobbles: [
				{
					time: 1710300000,
					track: {
						artists: ['Daft Punk', 'Pharrell Williams'],
						title: 'Get Lucky',
						album: { name: 'Random Access Memories' },
						length: 369
					},
					duration: 369
				},
				{
					time: null,
					track: { artists: ['Daft Punk'], title: 'Bad Time' }
				}
			]
		});

		expect(detectImportFormat(malojaJson, 'maloja-export.json')).toBe('maloja');
		const parsed = parseMalojaArchive(malojaJson, 'maloja-export.json');
		expect(parsed.listens).toHaveLength(1);
		expect(parsed.listens[0]).toMatchObject({
			artistName: 'Daft Punk, Pharrell Williams',
			trackName: 'Get Lucky',
			albumName: 'Random Access Memories',
			durationMs: 369000
		});
		expect(parsed.skipped).toBe(1);
		expect(parsed.issues[0]?.reason).toBe('Missing or invalid time timestamp');
	});

	it('chunks 25,000 plays into <=500-item batches strictly under 1 MB each', () => {
		const baseMs = new Date('2024-01-01T00:00:00Z').getTime();
		const listens = Array.from({ length: 25_000 }, (_, i) => ({
			artistName: `Artist ${i % 100}`,
			albumName: `Album ${i % 200}`,
			trackName: `Track Number ${i}`,
			listenedAt: new Date(baseMs + i * 240_000).toISOString(),
			durationMs: 210_000,
			releaseMbid: null,
			recordingMbid: null
		}));

		const batches = buildImportBatches(listens, { maxItems: 500 });
		expect(batches).toHaveLength(50);
		expect(batches.reduce((sum, b) => sum + b.length, 0)).toBe(25_000);
		for (const batch of batches) {
			expect(batch.length).toBeLessThanOrEqual(500);
			const payloadBytes = new TextEncoder().encode(
				JSON.stringify({ source: 'lastfm-csv', visibility: 'public', listens: batch })
			).length;
			expect(payloadBytes).toBeLessThan(1024 * 1024);
		}
	});
});
