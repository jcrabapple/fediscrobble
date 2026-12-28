const KNOWN_SOURCE_LABELS: Record<string, string> = {
	'import:spotify': 'Spotify import',
	'import:lastfm-csv': 'Last.fm CSV import',
	'import:listenbrainz': 'ListenBrainz import',
	'import:panoscrobbler': 'Pano Scrobbler import',
	'import:maloja': 'Maloja import',
	'import:archive-import': 'Archive import',
	'import:archive': 'Archive import',
	'lastfm-import': 'Last.fm import',
	'audioscrobbler-2.0': 'Last.fm scrobbler',
	lastfm: 'Last.fm',
	listenbrainz: 'ListenBrainz',
	spotify: 'Spotify',
	atproto: 'Bluesky / teal.fm',
	activitypub: 'Fediverse',
	plex: 'Plex'
};

function formatImportFallback(rawImportTarget: string): string {
	const cleaned = rawImportTarget.trim().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ');
	if (!cleaned) return 'Archive import';

	const titled = cleaned
		.split(' ')
		.map((word) => word.slice(0, 1).toUpperCase() + word.slice(1))
		.join(' ');
	return `${titled} import`;
}

/**
 * Formats internal scrobble `source` identifiers into plain, human-readable labels
 * while preserving custom player names supplied via `submission_client`.
 */
export function formatScrobbleSource(source: string | null | undefined): string {
	const trimmed = typeof source === 'string' ? source.trim() : '';
	if (!trimmed) return 'Music player';

	const normalized = trimmed.toLowerCase();
	const mapped = KNOWN_SOURCE_LABELS[normalized];
	if (mapped) return mapped;

	if (normalized.startsWith('import:')) {
		return formatImportFallback(trimmed.slice('import:'.length));
	}

	return trimmed;
}
