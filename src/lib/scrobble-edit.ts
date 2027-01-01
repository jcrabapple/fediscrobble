export interface ScrobbleEditMetadata {
	track: string;
	artist: string;
	album: string;
	albumArtist: string;
	recordingMbid: string;
	releaseMbid: string;
	isrc: string;
}

export interface MusicBrainzApplyPayload {
	track?: string;
	artist?: string;
	album?: string;
	recordingMbid?: string;
	releaseMbid?: string;
	isrc?: string;
}

export function countLinkedCatalogIds(
	values: Pick<ScrobbleEditMetadata, 'recordingMbid' | 'releaseMbid' | 'isrc'>,
	options?: { includeTrackSpecific?: boolean }
): number {
	const includeTrackSpecific = options?.includeTrackSpecific ?? true;
	let count = 0;
	if (includeTrackSpecific && values.recordingMbid.trim()) count += 1;
	if (values.releaseMbid.trim()) count += 1;
	if (includeTrackSpecific && values.isrc.trim()) count += 1;
	return count;
}

export function applyMusicBrainzMeta(
	current: ScrobbleEditMetadata,
	meta: MusicBrainzApplyPayload,
	options?: { allowTrackSpecificCatalogIds?: boolean }
): ScrobbleEditMetadata {
	const allowTrackSpecific = options?.allowTrackSpecificCatalogIds ?? true;
	return {
		track: meta.track ? meta.track : current.track,
		artist: meta.artist ? meta.artist : current.artist,
		album: meta.album ? meta.album : current.album,
		albumArtist: current.albumArtist,
		recordingMbid:
			allowTrackSpecific && meta.recordingMbid ? meta.recordingMbid : current.recordingMbid,
		releaseMbid: meta.releaseMbid ? meta.releaseMbid : current.releaseMbid,
		isrc: allowTrackSpecific && meta.isrc ? meta.isrc : current.isrc
	};
}

export function buildBulkEditUpdatePayload(
	values: ScrobbleEditMetadata,
	options: { allowTrackSpecificCatalogIds: boolean }
): Record<string, string> {
	const updatePayload: Record<string, string> = {};
	if (values.track.trim()) updatePayload.track = values.track.trim();
	if (values.artist.trim()) updatePayload.artist = values.artist.trim();
	if (values.album.trim()) updatePayload.album = values.album.trim();
	if (values.albumArtist.trim()) updatePayload.album_artist = values.albumArtist.trim();
	if (options.allowTrackSpecificCatalogIds && values.recordingMbid.trim()) {
		updatePayload.recording_mbid = values.recordingMbid.trim();
	}
	if (values.releaseMbid.trim()) updatePayload.release_mbid = values.releaseMbid.trim();
	if (options.allowTrackSpecificCatalogIds && values.isrc.trim()) {
		updatePayload.isrc = values.isrc.trim();
	}
	return updatePayload;
}
