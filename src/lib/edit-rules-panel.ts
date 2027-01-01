export interface EditRuleItem {
	id: string;
	kind: 'exact' | 'regex';
	name: string;
	enabled: boolean;
	priority: number;
	match_artist: string | null;
	match_track: string | null;
	match_album?: string | null;
	regex_pattern: string | null;
	regex_flags: string;
	regex_fields: string[];
	extract_mode: boolean;
	replace_artist: string | null;
	replace_track: string | null;
	replace_album: string | null;
	replace_album_artist: string | null;
	match_count: number;
}

export interface RuleSampleFields {
	artist: string;
	track: string;
	album: string;
	album_artist?: string;
}

export interface RetroactiveApplySample {
	id: string;
	before: RuleSampleFields;
	after: RuleSampleFields;
}

export interface DryRunPreviewResult {
	scanned: number;
	matched: number;
	samples: RetroactiveApplySample[];
	ruleId?: string | null;
	ruleName?: string | null;
}

export interface CreateRuleFormState {
	kind: 'exact' | 'regex';
	name: string;
	matchArtist: string;
	matchTrack: string;
	matchAlbum: string;
	replaceArtist: string;
	replaceTrack: string;
	replaceAlbum: string;
	replaceAlbumArtist: string;
	regexPattern: string;
	regexFields: string[];
	extractMode: boolean;
}

export const SUPPORTED_NAMED_GROUPS = ['artist', 'track', 'album', 'albumArtist'] as const;

export const REGEX_TARGET_FIELDS = ['track', 'artist', 'album', 'album_artist'] as const;

export type RegexTargetField = (typeof REGEX_TARGET_FIELDS)[number];

export const REGEX_TARGET_FIELD_LABELS: Record<RegexTargetField, string> = {
	track: 'Track',
	artist: 'Artist',
	album: 'Album',
	album_artist: 'Album artist'
};

export function formatRegexTargetField(field: string): string {
	return REGEX_TARGET_FIELD_LABELS[field as RegexTargetField] ?? field;
}

export interface EditRulePreset {
	id: string;
	label: string;
	name: string;
	regexPattern: string;
	regexFields: RegexTargetField[];
	replaceArtist: string;
	replaceAlbumArtist: string;
	replaceTrack: string;
	replaceAlbum: string;
}

export const EDIT_RULE_PRESETS: readonly EditRulePreset[] = [
	{
		id: 'strip-remaster',
		label: 'Strip remaster tags',
		name: 'Strip remaster suffixes',
		regexPattern:
			'\\s+(?:- (?:19|20)\\d{2} Remaster(?:ed)?|\\((?:19|20)\\d{2} Remaster(?:ed)?\\)|\\(Remaster(?:ed)?\\))$',
		regexFields: ['track', 'album'],
		replaceArtist: '',
		replaceAlbumArtist: '',
		replaceTrack: '',
		replaceAlbum: ''
	},
	{
		id: 'strip-featuring',
		label: 'Strip featuring artists',
		name: 'Strip featuring credits',
		regexPattern: '\\s+[\\(\\[]?(?:feat|ft|featuring)\\.? [^\\)\\]]+[\\)\\]]?$',
		regexFields: ['track'],
		replaceArtist: '',
		replaceAlbumArtist: '',
		replaceTrack: '',
		replaceAlbum: ''
	},
	{
		id: 'strip-live',
		label: 'Strip live suffix',
		name: 'Strip live tags',
		regexPattern: '\\s+(?:- Live|\\(Live\\))$',
		regexFields: ['track'],
		replaceArtist: '',
		replaceAlbumArtist: '',
		replaceTrack: '',
		replaceAlbum: ''
	},
	{
		id: 'strip-deluxe',
		label: 'Strip deluxe edition',
		name: 'Strip deluxe edition tags',
		regexPattern: '\\s+(?:- Deluxe(?: Edition)?|\\(Deluxe(?: Edition)?\\))$',
		regexFields: ['album'],
		replaceArtist: '',
		replaceAlbumArtist: '',
		replaceTrack: '',
		replaceAlbum: ''
	}
];

export function createEmptyRuleFormState(): CreateRuleFormState {
	return {
		kind: 'exact',
		name: '',
		matchArtist: '',
		matchTrack: '',
		matchAlbum: '',
		replaceArtist: '',
		replaceTrack: '',
		replaceAlbum: '',
		replaceAlbumArtist: '',
		regexPattern: '',
		regexFields: ['track'],
		extractMode: false
	};
}

export function ruleToFormState(rule: EditRuleItem): CreateRuleFormState {
	return {
		kind: rule.kind,
		name: rule.name ?? '',
		matchArtist: rule.match_artist ?? '',
		matchTrack: rule.match_track ?? '',
		matchAlbum: rule.match_album ?? '',
		replaceArtist: rule.replace_artist ?? '',
		replaceTrack: rule.replace_track ?? '',
		replaceAlbum: rule.replace_album ?? '',
		replaceAlbumArtist: rule.replace_album_artist ?? '',
		regexPattern: rule.regex_pattern ?? '',
		regexFields: rule.regex_fields.length > 0 ? [...rule.regex_fields] : ['track'],
		extractMode: Boolean(rule.extract_mode)
	};
}

export function presetToFormState(preset: EditRulePreset): CreateRuleFormState {
	return {
		kind: 'regex',
		name: preset.name,
		matchArtist: '',
		matchTrack: '',
		matchAlbum: '',
		replaceArtist: preset.replaceArtist,
		replaceTrack: preset.replaceTrack,
		replaceAlbum: preset.replaceAlbum,
		replaceAlbumArtist: preset.replaceAlbumArtist,
		regexPattern: preset.regexPattern,
		regexFields: [...preset.regexFields],
		extractMode: false
	};
}

export function buildCreateRulePayload(form: CreateRuleFormState): Record<string, unknown> {
	if (form.kind === 'exact') {
		return {
			kind: 'exact',
			name: form.name || undefined,
			match_artist: form.matchArtist,
			match_track: form.matchTrack,
			match_album: form.matchAlbum || undefined,
			replace_artist: form.replaceArtist || undefined,
			replace_track: form.replaceTrack || undefined,
			replace_album: form.replaceAlbum.trim() || undefined,
			replace_album_artist: form.replaceAlbumArtist.trim() || undefined
		};
	}

	return {
		kind: 'regex',
		name: form.name || undefined,
		regex_pattern: form.regexPattern,
		regex_fields: form.regexFields,
		extract_mode: form.extractMode,
		replace_artist: form.replaceArtist || undefined,
		replace_album_artist: form.replaceAlbumArtist || undefined,
		replace_track: form.replaceTrack,
		replace_album: form.replaceAlbum
	};
}

export function buildUpdateRulePayload(form: CreateRuleFormState): Record<string, unknown> {
	if (form.kind === 'exact') {
		return {
			kind: 'exact',
			name: form.name.trim(),
			match_artist: form.matchArtist,
			match_track: form.matchTrack,
			match_album: form.matchAlbum.trim() || null,
			replace_artist: form.replaceArtist.trim() || null,
			replace_track: form.replaceTrack.trim() || null,
			replace_album: form.replaceAlbum.trim() || null,
			replace_album_artist: form.replaceAlbumArtist.trim() || null
		};
	}

	return {
		kind: 'regex',
		name: form.name.trim(),
		regex_pattern: form.regexPattern,
		regex_fields: form.regexFields,
		extract_mode: form.extractMode,
		replace_artist: form.replaceArtist.trim() || null,
		replace_album_artist: form.replaceAlbumArtist.trim() || null,
		replace_track: form.replaceTrack,
		replace_album: form.replaceAlbum
	};
}

export interface SampleFieldDiff {
	field: 'artist' | 'track' | 'album' | 'album_artist';
	label: string;
	before: string;
	after: string;
}

export function extractSampleDiffs(sample: RetroactiveApplySample): SampleFieldDiff[] {
	const diffs: SampleFieldDiff[] = [];
	const pairs: Array<{
		field: SampleFieldDiff['field'];
		label: string;
		before: string;
		after: string;
	}> = [
		{
			field: 'artist',
			label: 'artist',
			before: sample.before.artist,
			after: sample.after.artist
		},
		{
			field: 'track',
			label: 'track',
			before: sample.before.track,
			after: sample.after.track
		},
		{
			field: 'album',
			label: 'album',
			before: sample.before.album,
			after: sample.after.album
		},
		{
			field: 'album_artist',
			label: 'album artist',
			before: sample.before.album_artist ?? '',
			after: sample.after.album_artist ?? ''
		}
	];

	for (const pair of pairs) {
		if (pair.before !== pair.after) {
			diffs.push(pair);
		}
	}

	return diffs;
}

export function formatSampleLine(fields: RuleSampleFields): string {
	const base = `${fields.artist} — ${fields.track}`;
	const parts = [base];
	if (fields.album) {
		parts.push(fields.album);
	}
	if (fields.album_artist && fields.album_artist !== fields.artist) {
		parts.push(`album artist: ${fields.album_artist}`);
	}
	return parts.join(' · ');
}

export function formatDryRunPreviewBanner(
	scanned: number,
	matched: number,
	ruleName?: string | null
): string {
	const scannedLabel = scanned.toLocaleString();
	const matchedLabel = matched.toLocaleString();
	const scopeLabel = ruleName ? `"${ruleName}"` : 'your active rules';
	if (matched === 0) {
		return `Dry-run preview: 0 of ${scannedLabel} recent scrobbles matched ${scopeLabel}.`;
	}
	return `Dry-run preview ready: ${matchedLabel} of ${scannedLabel} recent scrobbles matched ${scopeLabel}.`;
}

export function formatApplySummaryBanner(
	scanned: number,
	matched: number,
	updated: number,
	ruleName?: string | null
): string {
	const prefix = ruleName ? `Applied "${ruleName}"` : 'Applied rules';
	return `${prefix}: scanned ${scanned.toLocaleString()}, matched ${matched.toLocaleString()}, updated ${updated.toLocaleString()}.`;
}
