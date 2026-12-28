import { describe, expect, it } from 'vitest';
import {
	chunkMergeCleanClusters,
	formatDurationSpan,
	getMergePlanForCluster,
	type DuplicatePlayDto
} from './duplicates';

function makePlay(overrides: Partial<DuplicatePlayDto> & { id: string }): DuplicatePlayDto {
	return {
		trackName: 'Everything In Its Right Place',
		artistName: 'Radiohead',
		albumName: '',
		albumArtist: null,
		normalizedTrackKey: 'radiohead::everything in its right place',
		recordingMbid: null,
		trackMbId: null,
		artistMbidsCount: 0,
		hasArtistMbids: false,
		isrc: null,
		originUrl: null,
		mediaPlayer: null,
		durationMs: null,
		releaseId: null,
		source: 'listenbrainz',
		visibility: 'public',
		listenedAt: '2026-12-08T10:00:00.000Z',
		listenedAtMs: Date.parse('2026-12-08T10:00:00.000Z'),
		hasApActivityUri: false,
		hasAtprotoUri: false,
		hasAtprotoAlphaUri: false,
		metadataScore: 0,
		...overrides
	};
}

describe('duplicates shared helpers', () => {
	it('computes mergeable fields only for blank fields on the keeper', () => {
		const keeper = makePlay({
			id: 'keep-1',
			albumName: 'Kid A',
			recordingMbid: '11111111-1111-4111-8111-111111111111',
			isrc: 'GBAYE0000123',
			metadataScore: 3
		});
		const donor1 = makePlay({
			id: 'del-1',
			albumName: 'Kid A (Remaster)',
			originUrl: 'https://open.spotify.com/track/123',
			durationMs: 251_000,
			metadataScore: 2
		});
		const donor2 = makePlay({
			id: 'del-2',
			albumArtist: 'Radiohead',
			originUrl: 'https://music.apple.com/track/999',
			metadataScore: 1
		});

		const plan = getMergePlanForCluster(keeper, [donor1, donor2]);
		expect(plan.fields).toEqual(['albumArtist', 'originUrl', 'durationMs']);
		// Richer donor1 provides originUrl and durationMs; donor2 provides albumArtist
		expect(plan.byDonorId['del-1']).toEqual(['originUrl', 'durationMs']);
		expect(plan.byDonorId['del-2']).toEqual(['albumArtist']);
	});

	it('formats duration spans clearly', () => {
		expect(formatDurationSpan(0)).toBe('0s apart');
		expect(formatDurationSpan(45_000)).toBe('45s apart');
		expect(formatDurationSpan(120_000)).toBe('2m apart');
		expect(formatDurationSpan(138_000)).toBe('2m 18s apart');
	});

	it('chunks clusters into batches of at most 200 deletes including oversized clusters', () => {
		const manyDeletes = Array.from({ length: 450 }, (_, i) => `del-${i}`);
		const batches = chunkMergeCleanClusters(
			[
				{ keep_id: 'keep-big', delete_ids: manyDeletes },
				{ keep_id: 'keep-small', delete_ids: ['s1', 's2', 's3'] }
			],
			200
		);

		expect(batches).toHaveLength(3);
		expect(batches[0].reduce((sum, c) => sum + c.delete_ids.length, 0)).toBe(200);
		expect(batches[1].reduce((sum, c) => sum + c.delete_ids.length, 0)).toBe(200);
		expect(batches[2].reduce((sum, c) => sum + c.delete_ids.length, 0)).toBe(53);
	});
});
