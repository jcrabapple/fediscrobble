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

export function formatDryRunPreviewBanner(scanned: number, matched: number): string {
	const scannedLabel = scanned.toLocaleString();
	const matchedLabel = matched.toLocaleString();
	if (matched === 0) {
		return `Dry-run preview: 0 of ${scannedLabel} recent scrobbles matched your active rules.`;
	}
	return `Dry-run preview ready: ${matchedLabel} of ${scannedLabel} recent scrobbles matched your active rules.`;
}

export function formatApplySummaryBanner(
	scanned: number,
	matched: number,
	updated: number
): string {
	return `Applied rules: scanned ${scanned.toLocaleString()}, matched ${matched.toLocaleString()}, updated ${updated.toLocaleString()}.`;
}
