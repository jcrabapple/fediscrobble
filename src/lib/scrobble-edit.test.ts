import { describe, expect, it } from 'vitest';
import {
	applyMusicBrainzMeta,
	buildBulkEditUpdatePayload,
	countLinkedCatalogIds,
	type ScrobbleEditMetadata
} from './scrobble-edit';

const baseMeta: ScrobbleEditMetadata = {
	track: 'Teardrop',
	artist: 'Massive Attack',
	album: 'Mezzanine',
	albumArtist: 'Massive Attack',
	recordingMbid: '11111111-1111-4111-8111-111111111111',
	releaseMbid: '22222222-2222-4222-8222-222222222222',
	isrc: 'GBBPW9800012'
};

describe('countLinkedCatalogIds', () => {
	it('counts all non-empty catalog identifiers by default', () => {
		expect(countLinkedCatalogIds(baseMeta)).toBe(3);
		expect(
			countLinkedCatalogIds({
				recordingMbid: '  ',
				releaseMbid: '22222222-2222-4222-8222-222222222222',
				isrc: 'GBBPW9800012'
			})
		).toBe(2);
		expect(
			countLinkedCatalogIds({
				recordingMbid: '',
				releaseMbid: '',
				isrc: ''
			})
		).toBe(0);
	});

	it('excludes recording MBID and ISRC when includeTrackSpecific is false', () => {
		expect(countLinkedCatalogIds(baseMeta, { includeTrackSpecific: false })).toBe(1);
		expect(
			countLinkedCatalogIds(
				{
					recordingMbid: '11111111-1111-4111-8111-111111111111',
					releaseMbid: '',
					isrc: 'GBBPW9800012'
				},
				{ includeTrackSpecific: false }
			)
		).toBe(0);
	});
});

describe('applyMusicBrainzMeta', () => {
	it('applies all matching MusicBrainz fields in single-track mode', () => {
		const next = applyMusicBrainzMeta(
			{
				track: 'Teardrop (typo)',
				artist: 'Massive Attack',
				album: '',
				albumArtist: 'Massive Attack',
				recordingMbid: '',
				releaseMbid: '',
				isrc: ''
			},
			{
				track: 'Teardrop',
				artist: 'Massive Attack',
				album: 'Mezzanine',
				recordingMbid: 'rec-mbid',
				releaseMbid: 'rel-mbid',
				isrc: 'GBBPW9800012'
			}
		);

		expect(next).toEqual({
			track: 'Teardrop',
			artist: 'Massive Attack',
			album: 'Mezzanine',
			albumArtist: 'Massive Attack',
			recordingMbid: 'rec-mbid',
			releaseMbid: 'rel-mbid',
			isrc: 'GBBPW9800012'
		});
	});

	it('ignores recordingMbid and isrc when allowTrackSpecificCatalogIds is false', () => {
		const next = applyMusicBrainzMeta(
			{
				track: '',
				artist: '',
				album: '',
				albumArtist: '',
				recordingMbid: '',
				releaseMbid: '',
				isrc: ''
			},
			{
				artist: 'Massive Attack',
				album: 'Mezzanine',
				recordingMbid: 'rec-mbid',
				releaseMbid: 'rel-mbid',
				isrc: 'GBBPW9800012'
			},
			{ allowTrackSpecificCatalogIds: false }
		);

		expect(next.artist).toBe('Massive Attack');
		expect(next.album).toBe('Mezzanine');
		expect(next.releaseMbid).toBe('rel-mbid');
		expect(next.recordingMbid).toBe('');
		expect(next.isrc).toBe('');
	});
});

describe('buildBulkEditUpdatePayload', () => {
	it('includes recording_mbid and isrc when all selected spins share a track', () => {
		const payload = buildBulkEditUpdatePayload(baseMeta, {
			allowTrackSpecificCatalogIds: true
		});

		expect(payload).toEqual({
			track: 'Teardrop',
			artist: 'Massive Attack',
			album: 'Mezzanine',
			album_artist: 'Massive Attack',
			recording_mbid: '11111111-1111-4111-8111-111111111111',
			release_mbid: '22222222-2222-4222-8222-222222222222',
			isrc: 'GBBPW9800012'
		});
	});

	it('blocks recording_mbid and isrc across mixed tracks while keeping release_mbid', () => {
		const payload = buildBulkEditUpdatePayload(
			{
				track: '',
				artist: '',
				album: 'Mezzanine (Remastered)',
				albumArtist: '',
				recordingMbid: '11111111-1111-4111-8111-111111111111',
				releaseMbid: '22222222-2222-4222-8222-222222222222',
				isrc: 'GBBPW9800012'
			},
			{ allowTrackSpecificCatalogIds: false }
		);

		expect(payload).toEqual({
			album: 'Mezzanine (Remastered)',
			release_mbid: '22222222-2222-4222-8222-222222222222'
		});
		expect(payload.recording_mbid).toBeUndefined();
		expect(payload.isrc).toBeUndefined();
	});

	it('returns an empty payload when only blocked track-specific IDs are present across mixed tracks', () => {
		const payload = buildBulkEditUpdatePayload(
			{
				track: '  ',
				artist: '',
				album: '',
				albumArtist: '',
				recordingMbid: '11111111-1111-4111-8111-111111111111',
				releaseMbid: '',
				isrc: 'GBBPW9800012'
			},
			{ allowTrackSpecificCatalogIds: false }
		);

		expect(payload).toEqual({});
	});
});
