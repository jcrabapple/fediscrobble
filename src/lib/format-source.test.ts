import { describe, expect, it } from 'vitest';
import { formatScrobbleSource } from './format-source';

describe('formatScrobbleSource', () => {
	it('maps all known internal backend source identifiers to plain labels', () => {
		expect(formatScrobbleSource('import:spotify')).toBe('Spotify import');
		expect(formatScrobbleSource('import:lastfm-csv')).toBe('Last.fm CSV import');
		expect(formatScrobbleSource('import:listenbrainz')).toBe('ListenBrainz import');
		expect(formatScrobbleSource('import:panoscrobbler')).toBe('Pano Scrobbler import');
		expect(formatScrobbleSource('import:maloja')).toBe('Maloja import');
		expect(formatScrobbleSource('import:archive-import')).toBe('Archive import');
		expect(formatScrobbleSource('import:archive')).toBe('Archive import');
		expect(formatScrobbleSource('lastfm-import')).toBe('Last.fm import');
		expect(formatScrobbleSource('audioscrobbler-2.0')).toBe('Last.fm scrobbler');
		expect(formatScrobbleSource('listenbrainz')).toBe('ListenBrainz');
		expect(formatScrobbleSource('atproto')).toBe('Bluesky / teal.fm');
		expect(formatScrobbleSource('activitypub')).toBe('Fediverse');
		expect(formatScrobbleSource('plex')).toBe('Plex');
	});

	it('handles case-insensitivity and surrounding whitespace for known sources', () => {
		expect(formatScrobbleSource('  IMPORT:SPOTIFY  ')).toBe('Spotify import');
		expect(formatScrobbleSource('ATProto')).toBe('Bluesky / teal.fm');
		expect(formatScrobbleSource('AudioScrobbler-2.0')).toBe('Last.fm scrobbler');
		expect(formatScrobbleSource('  plex\n')).toBe('Plex');
	});

	it('formats unknown import:* prefixes cleanly', () => {
		expect(formatScrobbleSource('import:apple-music')).toBe('Apple Music import');
		expect(formatScrobbleSource('import:tidal_export')).toBe('Tidal Export import');
		expect(formatScrobbleSource('import:')).toBe('Archive import');
		expect(formatScrobbleSource('import:   ')).toBe('Archive import');
	});

	it('preserves unknown custom submission_client names verbatim after trimming', () => {
		expect(formatScrobbleSource('Pano Scrobbler')).toBe('Pano Scrobbler');
		expect(formatScrobbleSource('Navidrome')).toBe('Navidrome');
		expect(formatScrobbleSource('Web Scrobbler')).toBe('Web Scrobbler');
		expect(formatScrobbleSource('  foobar2000  ')).toBe('foobar2000');
		expect(formatScrobbleSource('FediScrobble Android')).toBe('FediScrobble Android');
	});

	it('falls back gracefully for empty, null, or undefined values', () => {
		expect(formatScrobbleSource('')).toBe('Music player');
		expect(formatScrobbleSource('   ')).toBe('Music player');
		expect(formatScrobbleSource(null)).toBe('Music player');
		expect(formatScrobbleSource(undefined)).toBe('Music player');
	});
});
