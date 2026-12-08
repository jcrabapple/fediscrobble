import { describe, expect, it } from 'vitest';
import { normalizeAlbumKey, normalizeTrackKey, stripEditionSuffixes } from './metadata';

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
});
