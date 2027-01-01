import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import EditRulesPanel from './components/EditRulesPanel.svelte';
import {
	EDIT_RULE_PRESETS,
	REGEX_TARGET_FIELDS,
	REGEX_TARGET_FIELD_LABELS,
	SUPPORTED_NAMED_GROUPS,
	buildCreateRulePayload,
	buildUpdateRulePayload,
	createEmptyRuleFormState,
	extractSampleDiffs,
	formatApplySummaryBanner,
	formatDryRunPreviewBanner,
	formatRegexTargetField,
	formatSampleLine,
	presetToFormState,
	ruleToFormState,
	type EditRuleItem
} from './edit-rules-panel';
import { validateSafeRegexPattern } from './server/edit-rules';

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

	it('formats dry-run preview and apply summary banners for all rules and single rules', () => {
		expect(formatDryRunPreviewBanner(2000, 14)).toBe(
			'Dry-run preview ready: 14 of 2,000 recent scrobbles matched your active rules.'
		);
		expect(formatDryRunPreviewBanner(2000, 0)).toBe(
			'Dry-run preview: 0 of 2,000 recent scrobbles matched your active rules.'
		);
		expect(formatDryRunPreviewBanner(2000, 5, 'Strip remaster suffixes')).toBe(
			'Dry-run preview ready: 5 of 2,000 recent scrobbles matched "Strip remaster suffixes".'
		);
		expect(formatDryRunPreviewBanner(2000, 0, 'Strip remaster suffixes')).toBe(
			'Dry-run preview: 0 of 2,000 recent scrobbles matched "Strip remaster suffixes".'
		);
		expect(formatApplySummaryBanner(2000, 14, 14)).toBe(
			'Applied rules: scanned 2,000, matched 14, updated 14.'
		);
		expect(formatApplySummaryBanner(2000, 5, 5, 'Strip remaster suffixes')).toBe(
			'Applied "Strip remaster suffixes": scanned 2,000, matched 5, updated 5.'
		);
	});

	it('exposes the four supported named capture groups', () => {
		expect(SUPPORTED_NAMED_GROUPS).toEqual(['artist', 'track', 'album', 'albumArtist']);
	});
});

describe('target field labels, starter presets, and edit form helpers', () => {
	it('maps every regex target field to a plain-language label', () => {
		expect(REGEX_TARGET_FIELDS.map(formatRegexTargetField)).toEqual([
			'Track',
			'Artist',
			'Album',
			'Album artist'
		]);
		expect(REGEX_TARGET_FIELD_LABELS.album_artist).toBe('Album artist');
		expect(formatRegexTargetField('unknown_field')).toBe('unknown_field');
	});

	it('defaults new rule form state to exact mode', () => {
		const empty = createEmptyRuleFormState();
		expect(empty.kind).toBe('exact');
		expect(empty.regexFields).toEqual(['track']);
		expect(empty.extractMode).toBe(false);
	});

	it('populates form state from saved rules and builds explicit null update payloads', () => {
		const savedExact: EditRuleItem = {
			id: 'rule-1',
			kind: 'exact',
			name: 'Normalize Hey Jude',
			enabled: true,
			priority: 200,
			match_artist: 'the beatles',
			match_track: 'hey jude - 2015 remaster',
			match_album: '1',
			regex_pattern: null,
			regex_flags: 'i',
			regex_fields: [],
			extract_mode: false,
			replace_artist: 'The Beatles',
			replace_track: 'Hey Jude',
			replace_album: null,
			replace_album_artist: 'The Beatles',
			match_count: 14
		};

		const loaded = ruleToFormState(savedExact);
		expect(loaded.kind).toBe('exact');
		expect(loaded.name).toBe('Normalize Hey Jude');
		expect(loaded.matchArtist).toBe('the beatles');
		expect(loaded.matchTrack).toBe('hey jude - 2015 remaster');
		expect(loaded.matchAlbum).toBe('1');
		expect(loaded.replaceArtist).toBe('The Beatles');
		expect(loaded.replaceTrack).toBe('Hey Jude');
		expect(loaded.replaceAlbum).toBe('');
		expect(loaded.replaceAlbumArtist).toBe('The Beatles');
		expect(loaded.regexFields).toEqual(['track']);

		// Clearing optional fields sends explicit null so PATCH clears them on the server
		const updatePayload = buildUpdateRulePayload({
			...loaded,
			matchAlbum: '',
			replaceAlbumArtist: ''
		});
		expect(updatePayload).toEqual({
			kind: 'exact',
			name: 'Normalize Hey Jude',
			match_artist: 'the beatles',
			match_track: 'hey jude - 2015 remaster',
			match_album: null,
			replace_artist: 'The Beatles',
			replace_track: 'Hey Jude',
			replace_album: null,
			replace_album_artist: null
		});
	});

	it('validates all starter presets against the server regex safety checker and strips expected suffixes', () => {
		expect(EDIT_RULE_PRESETS.map((p) => p.id)).toEqual([
			'strip-remaster',
			'strip-featuring',
			'strip-live',
			'strip-deluxe'
		]);

		for (const preset of EDIT_RULE_PRESETS) {
			expect(() => validateSafeRegexPattern(preset.regexPattern, 'i', false)).not.toThrow();
			const formState = presetToFormState(preset);
			expect(formState.kind).toBe('regex');
			expect(formState.name).toBe(preset.name);
			expect(formState.regexPattern).toBe(preset.regexPattern);
			expect(formState.regexFields).toEqual(preset.regexFields);
		}

		const remaster = new RegExp(EDIT_RULE_PRESETS[0].regexPattern, 'i');
		expect('Heroes - 2017 Remaster'.replace(remaster, '')).toBe('Heroes');
		expect('"Heroes" (2017 Remaster)'.replace(remaster, '')).toBe('"Heroes"');

		const featuring = new RegExp(EDIT_RULE_PRESETS[1].regexPattern, 'i');
		expect('Saku (feat. Clara La San)'.replace(featuring, '')).toBe('Saku');
		expect('Saku ft. Clara La San'.replace(featuring, '')).toBe('Saku');

		const live = new RegExp(EDIT_RULE_PRESETS[2].regexPattern, 'i');
		expect('Heroes - Live'.replace(live, '')).toBe('Heroes');
		expect('Heroes (Live)'.replace(live, '')).toBe('Heroes');

		const deluxe = new RegExp(EDIT_RULE_PRESETS[3].regexPattern, 'i');
		expect('Kid A (Deluxe Edition)'.replace(deluxe, '')).toBe('Kid A');
		expect('Kid A - Deluxe Edition'.replace(deluxe, '')).toBe('Kid A');
	});
});

describe('EditRulesPanel SSR markup', () => {
	it('renders unified sections, exact-replace default with placeholders, starter presets, and scoped testing', () => {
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

		// Defaults to Exact replace mode with Keep original value placeholders on all four replacement fields
		expect(body).toContain('Exact replace');
		expect(body).toContain('Regex cleanup');
		expect(body).toContain('Replace artist');
		expect(body).toContain('Replace album artist');
		expect(body).toContain('Replace track');
		expect(body).toContain('Replace album');
		const keepOriginalMatches = body.match(/placeholder="Keep original value"/g) ?? [];
		expect(keepOriginalMatches).toHaveLength(4);

		// Starter preset chips are rendered
		expect(body).toContain('Strip remaster tags');
		expect(body).toContain('Strip featuring artists');
		expect(body).toContain('Strip live suffix');
		expect(body).toContain('Strip deluxe edition');

		// Scoped sample tester controls
		expect(body).toContain('Draft rule');
		expect(body).toContain('All saved rules');
		expect(body).toContain('Test draft rule');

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
