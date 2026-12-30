import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import EditRulesPanel from './components/EditRulesPanel.svelte';
import {
	SUPPORTED_NAMED_GROUPS,
	buildCreateRulePayload,
	extractSampleDiffs,
	formatApplySummaryBanner,
	formatDryRunPreviewBanner,
	formatSampleLine
} from './edit-rules-panel';

describe('buildCreateRulePayload', () => {
	it('includes replace_artist and replace_album_artist in regex mode when provided', () => {
		const payload = buildCreateRulePayload({
			kind: 'regex',
			name: 'Normalize featured artists',
			matchArtist: '',
			matchTrack: '',
			matchAlbum: '',
			replaceArtist: '$1',
			replaceAlbumArtist: '$1',
			replaceTrack: '',
			replaceAlbum: '',
			regexPattern: '^(.+?)\\s+feat\\.\\s+.+$',
			regexFields: ['artist', 'album_artist'],
			extractMode: false
		});

		expect(payload).toEqual({
			kind: 'regex',
			name: 'Normalize featured artists',
			regex_pattern: '^(.+?)\\s+feat\\.\\s+.+$',
			regex_fields: ['artist', 'album_artist'],
			extract_mode: false,
			replace_artist: '$1',
			replace_album_artist: '$1',
			replace_track: '',
			replace_album: ''
		});
	});

	it('omits empty optional replace_artist and replace_album_artist in regex mode', () => {
		const payload = buildCreateRulePayload({
			kind: 'regex',
			name: '',
			matchArtist: '',
			matchTrack: '',
			matchAlbum: '',
			replaceArtist: '',
			replaceAlbumArtist: '',
			replaceTrack: '',
			replaceAlbum: '',
			regexPattern: '\\s*\\(Remastered\\)$',
			regexFields: ['track'],
			extractMode: false
		});

		expect(payload).toEqual({
			kind: 'regex',
			name: undefined,
			regex_pattern: '\\s*\\(Remastered\\)$',
			regex_fields: ['track'],
			extract_mode: false,
			replace_artist: undefined,
			replace_album_artist: undefined,
			replace_track: '',
			replace_album: ''
		});
	});

	it('builds exact replacement payload with optional album and album_artist fields', () => {
		const payload = buildCreateRulePayload({
			kind: 'exact',
			name: 'Fix album artist',
			matchArtist: 'Bicep feat. Clara La San',
			matchTrack: 'Saku',
			matchAlbum: 'Isles',
			replaceArtist: 'Bicep',
			replaceAlbumArtist: 'Bicep',
			replaceTrack: '',
			replaceAlbum: '',
			regexPattern: '',
			regexFields: ['track'],
			extractMode: false
		});

		expect(payload).toEqual({
			kind: 'exact',
			name: 'Fix album artist',
			match_artist: 'Bicep feat. Clara La San',
			match_track: 'Saku',
			match_album: 'Isles',
			replace_artist: 'Bicep',
			replace_album_artist: 'Bicep',
			replace_track: undefined,
			replace_album: undefined
		});
	});
});

describe('sample diff and banner formatters', () => {
	it('extracts only changed fields from a retroactive sample', () => {
		const diffs = extractSampleDiffs({
			id: 'scrobble-1',
			before: {
				artist: 'Bicep feat. Clara La San',
				track: 'Saku (Remastered)',
				album: 'Isles',
				album_artist: 'Bicep feat. Clara La San'
			},
			after: {
				artist: 'Bicep',
				track: 'Saku',
				album: 'Isles',
				album_artist: 'Bicep'
			}
		});

		expect(diffs.map((d) => d.field)).toEqual(['artist', 'track', 'album_artist']);
	});

	it('formats sample lines with optional album and distinct album_artist', () => {
		expect(
			formatSampleLine({
				artist: 'Radiohead',
				track: 'Everything In Its Right Place',
				album: 'Kid A',
				album_artist: 'Radiohead'
			})
		).toBe('Radiohead — Everything In Its Right Place · Kid A');

		expect(
			formatSampleLine({
				artist: 'Bicep feat. Clara La San',
				track: 'Saku',
				album: 'Isles',
				album_artist: 'Bicep'
			})
		).toBe('Bicep feat. Clara La San — Saku · Isles · album artist: Bicep');
	});

	it('formats dry-run preview and apply summary banners', () => {
		expect(formatDryRunPreviewBanner(2000, 14)).toBe(
			'Dry-run preview ready: 14 of 2,000 recent scrobbles matched your active rules.'
		);
		expect(formatDryRunPreviewBanner(2000, 0)).toBe(
			'Dry-run preview: 0 of 2,000 recent scrobbles matched your active rules.'
		);
		expect(formatApplySummaryBanner(2000, 14, 14)).toBe(
			'Applied rules: scanned 2,000, matched 14, updated 14.'
		);
	});

	it('exposes the four supported named capture groups', () => {
		expect(SUPPORTED_NAMED_GROUPS).toEqual(['artist', 'track', 'album', 'albumArtist']);
	});
});

describe('EditRulesPanel SSR markup', () => {
	it('renders unified sections without nested fs-panel cards or duplicate export links', () => {
		const { body } = render(EditRulesPanel, {
			props: { applyEditRulesOnImport: true }
		});

		// No nested .fs-panel cards (only the ConfirmDialog element itself uses fs-panel)
		expect(body).not.toContain('class="fs-panel p-5"');
		expect(body).not.toContain('/api/export?format=csv');
		expect(body).not.toContain('/api/export?format=jsonl');

		// Import preference switch reflects prop
		expect(body).toContain('role="switch"');
		expect(body).toContain('aria-checked="true"');
		expect(body).toContain('Apply edit rules on import');

		// Regex artist & album artist replacement fields are rendered
		expect(body).toContain('Replace artist with');
		expect(body).toContain('Replace album artist with');
		expect(body).toContain('Replace track with');
		expect(body).toContain('Replace album with');

		// Two-step preview and apply controls (Apply changes disabled before preview)
		expect(body).toContain('Preview matches');
		expect(body).toContain('Apply changes');
		expect(body).toMatch(/disabled[^>]*>[\s\S]*?Apply changes/);
	});

	it('renders applyEditRulesOnImport switch unchecked when false', () => {
		const { body } = render(EditRulesPanel, {
			props: { applyEditRulesOnImport: false }
		});

		expect(body).toContain('role="switch"');
		expect(body).toContain('aria-checked="false"');
	});
});
