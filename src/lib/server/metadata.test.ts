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

	it('resists ReDoS on adversarial bracketed edition strings', () => {
		const adversarial = `Track (${' live'.repeat(2000)}`;
		const start = performance.now();
		const cleaned = stripEditionSuffixes(adversarial);
		const elapsedMs = performance.now() - start;

		expect(elapsedMs).toBeLessThan(100);
		expect(cleaned.length).toBeGreaterThan(0);
		expect(stripEditionSuffixes('Song Name (Live at Red Rocks)')).toBe('Song Name');
		expect(stripEditionSuffixes('Song Name [2024 Remaster]')).toBe('Song Name');
	});
});
