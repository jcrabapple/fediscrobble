<script module lang="ts">
	export interface ManualScrobbleValues {
		artistName?: string;
		trackName?: string;
		albumName?: string;
		timestampMode?: 'now' | 'custom';
		listenedAt?: string;
		visibility?: 'public' | 'unlisted' | 'followers';
	}
</script>

<script lang="ts">
	import { tick } from 'svelte';
	import { enhance } from '$app/forms';
	import AlbumArt from '#lib/components/AlbumArt.svelte';
	import FormField from '#lib/components/FormField.svelte';
	import { announceAssertive } from '#lib/announcer.svelte';
	import {
		MAX_ALBUM_BATCH_TRACKS,
		computeStaggeredTimestamps,
		formatEditionLabel,
		formatListenClockTime,
		formatTotalDuration,
		formatTrackDuration,
		parseAlbumInput,
		type AlbumAnchorMode,
		type AlbumArtistCredit,
		type AlbumBatchTrackPayload,
		type AlbumEditionOption,
		type AlbumMediumGroup,
		type AlbumTrackItem
	} from '#lib/album-batch';

	type Visibility = 'public' | 'unlisted' | 'followers';
	type ModalMode = 'single' | 'album';

	interface MbSearchItem {
		mbid: string;
		title: string;
		artist: string;
		artists?: AlbumArtistCredit[];
		release_year?: number | null;
		cover_url?: string | null;
	}

	interface MbLookupMediumRaw {
		position: number;
		format: string | null;
		title: string | null;
		track_count: number;
		tracks: Array<{
			position: number;
			number: string;
			title: string;
			artist: string;
			artists: AlbumArtistCredit[];
			duration_ms: number | null;
			recording_mbid: string | null;
			track_mbid: string | null;
			isrc: string | null;
		}>;
	}

	interface MbLookupResponse {
		type: string;
		mbid: string;
		title: string;
		artist: string;
		artists?: AlbumArtistCredit[];
		release_group_mbid?: string | null;
		cover_url?: string | null;
		releases?: AlbumEditionOption[];
		media?: MbLookupMediumRaw[];
		error?: string;
	}

	interface SelectedAlbumState {
		title: string;
		artist: string;
		artists: AlbumArtistCredit[];
		year: number | null;
		coverUrl: string | null;
		releaseGroupMbid: string | null;
		editions: AlbumEditionOption[];
		selectedEditionMbid: string | null;
		media: AlbumMediumGroup[];
	}

	interface Props {
		open: boolean;
		actionHref: string;
		albumActionHref: string;
		defaultVisibility: Visibility;
		triggerEl?: HTMLElement | null;
		serverError?: string | null;
		serverDuplicate?: boolean;
		serverValues?: ManualScrobbleValues | null;
		onclose: () => void;
		onrecorded: (payload: { trackName: string; artistName: string }) => void | Promise<void>;
		onalbumrecorded: (payload: {
			recorded: number;
			duplicates: number;
			albumName?: string;
		}) => void | Promise<void>;
	}

	let {
		open,
		actionHref,
		albumActionHref,
		defaultVisibility,
		triggerEl = null,
		serverError = null,
		serverDuplicate = false,
		serverValues = null,
		onclose,
		onrecorded,
		onalbumrecorded
	}: Props = $props();

	let dialogEl = $state<HTMLDialogElement | null>(null);
	let singleTabEl = $state<HTMLButtonElement | null>(null);
	let albumTabEl = $state<HTMLButtonElement | null>(null);
	let albumSearchInputEl = $state<HTMLInputElement | null>(null);
	let previouslyFocused: HTMLElement | null = null;

	let mode = $state<ModalMode>('single');

	// Single track state
	let artistName = $state('');
	let trackName = $state('');
	let albumName = $state('');
	let timestampMode = $state<'now' | 'custom'>('now');
	let listenedAt = $state('');
	let visibility = $state<Visibility>('public');
	let tzOffsetMinutes = $state('');
	let submitting = $state(false);
	let inlineError = $state<string | null>(null);
	let isDuplicate = $state(false);

	// Album batch state
	let albumQuery = $state('');
	let searchLoading = $state(false);
	let releaseLoading = $state(false);
	let searchResults = $state<MbSearchItem[]>([]);
	let showSearchResults = $state(false);
	let searchHasRun = $state(false);
	let albumError = $state<string | null>(null);
	let selectedAlbum = $state<SelectedAlbumState | null>(null);
	let checkedTrackIds = $state<Record<string, boolean>>({});
	let albumAnchorMode = $state<AlbumAnchorMode>('finished_now');
	let albumAnchorDateTime = $state('');
	let albumNowMs = $state(Date.now());

	let searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
	let searchAbortController: AbortController | null = null;
	let lookupAbortController: AbortController | null = null;
	let searchRequestSeq = 0;
	let lookupRequestSeq = 0;

	let initializedFromServer = false;
	$effect(() => {
		if (!initializedFromServer) {
			initializedFromServer = true;
			visibility = serverValues?.visibility ?? defaultVisibility;
			if (serverValues) {
				artistName = serverValues.artistName ?? '';
				trackName = serverValues.trackName ?? '';
				albumName = serverValues.albumName ?? '';
				timestampMode = serverValues.timestampMode === 'custom' ? 'custom' : 'now';
				listenedAt = serverValues.listenedAt ?? '';
			}
			if (serverError) {
				inlineError = serverError;
				isDuplicate = serverDuplicate;
			}
		}
	});

	function formatLocalDateTimeInput(date: Date): string {
		const pad = (n: number) => String(n).padStart(2, '0');
		return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
	}

	function maxLocalDateTimeInput(): string {
		return formatLocalDateTimeInput(new Date(Date.now() + 5 * 60 * 1000));
	}

	function parseLocalDateTimeMs(raw: string): number | null {
		const trimmed = raw.trim();
		if (!trimmed) return null;
		const parsed = new Date(trimmed);
		const ms = parsed.getTime();
		return Number.isNaN(ms) ? null : ms;
	}

	function abortPendingSearch() {
		searchRequestSeq += 1;
		searchAbortController?.abort();
		searchAbortController = null;
		searchLoading = false;
	}

	function cancelPendingAlbumRequests() {
		if (searchDebounceTimer) {
			clearTimeout(searchDebounceTimer);
			searchDebounceTimer = null;
		}
		abortPendingSearch();
		lookupRequestSeq += 1;
		lookupAbortController?.abort();
		lookupAbortController = null;
		releaseLoading = false;
	}

	function resetFormFields() {
		artistName = '';
		trackName = '';
		albumName = '';
		timestampMode = 'now';
		listenedAt = '';
		visibility = defaultVisibility;
		inlineError = null;
		isDuplicate = false;
	}

	function resetAlbumState() {
		cancelPendingAlbumRequests();
		albumQuery = '';
		searchLoading = false;
		releaseLoading = false;
		searchResults = [];
		showSearchResults = false;
		searchHasRun = false;
		albumError = null;
		selectedAlbum = null;
		checkedTrackIds = {};
		albumAnchorMode = 'finished_now';
		albumAnchorDateTime = '';
		albumNowMs = Date.now();
	}

	function restoreFocus() {
		const target = triggerEl ?? previouslyFocused;
		previouslyFocused = null;
		if (target && target.isConnected) {
			target.focus();
		}
	}

	function getFocusableElements(container: HTMLElement): HTMLElement[] {
		const selector = [
			'a[href]',
			'button:not(:disabled):not([tabindex="-1"])',
			'input:not(:disabled):not([type="hidden"])',
			'select:not(:disabled)',
			'textarea:not(:disabled)',
			'[tabindex]:not([tabindex="-1"])'
		].join(',');
		return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
			(el) => el.offsetParent !== null || el === document.activeElement
		);
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key !== 'Tab' || !dialogEl) return;
		const focusables = getFocusableElements(dialogEl);
		if (focusables.length === 0) return;

		const first = focusables[0];
		const last = focusables[focusables.length - 1];
		const active = document.activeElement as HTMLElement | null;

		if (e.shiftKey) {
			if (!active || active === first || !dialogEl.contains(active)) {
				e.preventDefault();
				last.focus();
			}
		} else if (!active || active === last || !dialogEl.contains(active)) {
			e.preventDefault();
			first.focus();
		}
	}

	function handleBackdropClick(e: MouseEvent) {
		if (e.target === dialogEl && !submitting) {
			onclose();
		}
	}

	function handleDialogClose() {
		cancelPendingAlbumRequests();
		inlineError = null;
		isDuplicate = false;
		if (open) {
			onclose();
		}
		restoreFocus();
	}

	function handleTimestampModeChange(nextMode: 'now' | 'custom') {
		timestampMode = nextMode;
		if (nextMode === 'custom' && !listenedAt) {
			listenedAt = formatLocalDateTimeInput(new Date());
		}
	}

	function switchMode(nextMode: ModalMode, focusTab = false) {
		if (submitting || mode === nextMode) return;
		mode = nextMode;
		inlineError = null;
		isDuplicate = false;
		if (nextMode === 'album') {
			albumNowMs = Date.now();
		}
		if (focusTab) {
			void tick().then(() => {
				if (nextMode === 'single') singleTabEl?.focus();
				else albumTabEl?.focus();
			});
		}
	}

	function handleTabKeydown(e: KeyboardEvent) {
		if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
			e.preventDefault();
			switchMode(mode === 'single' ? 'album' : 'single', true);
		} else if (e.key === 'Home') {
			e.preventDefault();
			switchMode('single', true);
		} else if (e.key === 'End') {
			e.preventDefault();
			switchMode('album', true);
		}
	}

	function mapRawMediaToGroups(rawMedia: MbLookupMediumRaw[] | undefined): AlbumMediumGroup[] {
		if (!Array.isArray(rawMedia)) return [];
		return rawMedia.map((disc, dIdx) => {
			const discPos = disc.position || dIdx + 1;
			const tracks: AlbumTrackItem[] = (disc.tracks ?? []).map((t, tIdx) => ({
				id: `d${discPos}-t${t.position || tIdx + 1}-${tIdx}-${t.track_mbid ?? t.recording_mbid ?? ''}`,
				discPosition: discPos,
				position: t.position || tIdx + 1,
				number: t.number || String(t.position || tIdx + 1),
				title: t.title,
				artist: t.artist,
				artists: t.artists ?? [],
				durationMs: t.duration_ms,
				recordingMbid: t.recording_mbid,
				trackMbid: t.track_mbid,
				isrc: t.isrc
			}));
			return {
				position: discPos,
				format: disc.format,
				title: disc.title,
				trackCount: disc.track_count || tracks.length,
				tracks
			};
		});
	}

	function checkAllTracksInMedia(media: AlbumMediumGroup[]) {
		const next: Record<string, boolean> = {};
		for (const disc of media) {
			for (const track of disc.tracks) {
				next[track.id] = true;
			}
		}
		checkedTrackIds = next;
	}

	function extractYearFromDate(dateStr: string | null | undefined): number | null {
		const match = dateStr?.match(/^(\d{4})/);
		return match ? Number.parseInt(match[1], 10) : null;
	}

	async function loadReleaseTracklist(
		releaseMbid: string,
		preserveMeta?: {
			title?: string;
			artist?: string;
			artists?: AlbumArtistCredit[];
			year?: number | null;
			coverUrl?: string | null;
			releaseGroupMbid?: string | null;
			editions?: AlbumEditionOption[];
		}
	) {
		abortPendingSearch();
		lookupAbortController?.abort();
		const controller = new AbortController();
		lookupAbortController = controller;
		const reqId = ++lookupRequestSeq;

		releaseLoading = true;
		albumError = null;
		showSearchResults = false;

		try {
			const res = await fetch(
				`/api/v1/musicbrainz/lookup?type=release&mbid=${encodeURIComponent(releaseMbid)}`,
				{ signal: controller.signal }
			);
			const body = (await res.json().catch(() => ({}))) as Partial<MbLookupResponse>;
			if (reqId !== lookupRequestSeq) return;
			if (!res.ok || !body.mbid) {
				albumError = body.error ?? 'Could not load album tracklist from MusicBrainz.';
				return;
			}

			const media = mapRawMediaToGroups(body.media);
			const singleReleaseOption = body.releases?.[0];
			const existingEditions = preserveMeta?.editions ?? selectedAlbum?.editions ?? [];
			const editions =
				existingEditions.length > 0
					? existingEditions.map((ed) =>
							ed.mbid === body.mbid && singleReleaseOption
								? {
										...ed,
										track_count: singleReleaseOption.track_count ?? ed.track_count,
										format: singleReleaseOption.format ?? ed.format
									}
								: ed
						)
					: (body.releases ?? []);

			selectedAlbum = {
				title: body.title || preserveMeta?.title || 'Untitled album',
				artist: body.artist || preserveMeta?.artist || '',
				artists: body.artists ?? preserveMeta?.artists ?? [],
				year:
					preserveMeta?.year ??
					extractYearFromDate(singleReleaseOption?.date) ??
					selectedAlbum?.year ??
					null,
				coverUrl: body.cover_url ?? preserveMeta?.coverUrl ?? selectedAlbum?.coverUrl ?? null,
				releaseGroupMbid:
					body.release_group_mbid ??
					preserveMeta?.releaseGroupMbid ??
					selectedAlbum?.releaseGroupMbid ??
					null,
				editions,
				selectedEditionMbid: body.mbid,
				media
			};

			checkAllTracksInMedia(media);
			albumNowMs = Date.now();

			const totalTracks = media.reduce((sum, d) => sum + d.tracks.length, 0);
			if (totalTracks === 0) {
				albumError = 'This edition has no tracklist on MusicBrainz. Try another edition.';
			}
		} catch (err) {
			if (err instanceof DOMException && err.name === 'AbortError') return;
			if (reqId !== lookupRequestSeq) return;
			albumError = 'Network error while loading release tracklist.';
		} finally {
			if (reqId === lookupRequestSeq) {
				releaseLoading = false;
			}
		}
	}

	async function selectReleaseGroup(item: {
		mbid: string;
		title: string;
		artist: string;
		artists?: AlbumArtistCredit[];
		release_year?: number | null;
		cover_url?: string | null;
	}) {
		abortPendingSearch();
		lookupAbortController?.abort();
		const controller = new AbortController();
		lookupAbortController = controller;
		const reqId = ++lookupRequestSeq;

		releaseLoading = true;
		albumError = null;
		showSearchResults = false;
		if (item.title) {
			albumQuery = item.title;
		}

		try {
			const res = await fetch(
				`/api/v1/musicbrainz/lookup?type=release-group&mbid=${encodeURIComponent(item.mbid)}`,
				{ signal: controller.signal }
			);
			const body = (await res.json().catch(() => ({}))) as Partial<MbLookupResponse>;
			if (reqId !== lookupRequestSeq) return;
			if (!res.ok || !body.mbid) {
				albumError = body.error ?? 'Could not load editions for this album.';
				return;
			}
			if (!albumQuery.trim() && body.title) {
				albumQuery = body.title;
			}

			const editions = body.releases ?? [];
			if (editions.length === 0) {
				selectedAlbum = {
					title: body.title || item.title,
					artist: body.artist || item.artist,
					artists: body.artists ?? item.artists ?? [],
					year: item.release_year ?? null,
					coverUrl: body.cover_url ?? item.cover_url ?? null,
					releaseGroupMbid: body.mbid,
					editions: [],
					selectedEditionMbid: null,
					media: []
				};
				checkedTrackIds = {};
				albumError = 'No release editions were found for this album on MusicBrainz.';
				return;
			}

			const firstEdition = editions[0];
			await loadReleaseTracklist(firstEdition.mbid, {
				title: body.title || item.title,
				artist: body.artist || item.artist,
				artists: body.artists ?? item.artists ?? [],
				year: item.release_year ?? extractYearFromDate(firstEdition.date),
				coverUrl: body.cover_url ?? item.cover_url ?? firstEdition.cover_url ?? null,
				releaseGroupMbid: body.mbid,
				editions
			});
		} catch (err) {
			if (err instanceof DOMException && err.name === 'AbortError') return;
			if (reqId !== lookupRequestSeq) return;
			albumError = 'Network error while loading album editions.';
		} finally {
			if (reqId === lookupRequestSeq) {
				releaseLoading = false;
			}
		}
	}

	async function lookupDirectAlbumInput(
		parsed:
			| { kind: 'url'; entityType: 'release' | 'release-group'; mbid: string; url: string }
			| { kind: 'uuid'; mbid: string }
	) {
		abortPendingSearch();
		lookupAbortController?.abort();
		const controller = new AbortController();
		lookupAbortController = controller;
		const reqId = ++lookupRequestSeq;

		releaseLoading = true;
		albumError = null;
		showSearchResults = false;

		try {
			if (parsed.kind === 'url') {
				if (parsed.entityType === 'release') {
					await loadReleaseTracklist(parsed.mbid);
					return;
				}
				await selectReleaseGroup({ mbid: parsed.mbid, title: '', artist: '' });
				return;
			}

			// Bare UUID: try release first, then fall back to release-group on 404
			const relRes = await fetch(
				`/api/v1/musicbrainz/lookup?type=release&mbid=${encodeURIComponent(parsed.mbid)}`,
				{ signal: controller.signal }
			);
			if (reqId !== lookupRequestSeq) return;
			if (relRes.ok) {
				const body = (await relRes.json().catch(() => ({}))) as Partial<MbLookupResponse>;
				if (reqId !== lookupRequestSeq) return;
				if (!body.mbid) {
					albumError = 'Could not load album tracklist from MusicBrainz.';
					return;
				}
				const media = mapRawMediaToGroups(body.media);
				const singleOpt = body.releases?.[0];
				selectedAlbum = {
					title: body.title || 'Untitled album',
					artist: body.artist || '',
					artists: body.artists ?? [],
					year: extractYearFromDate(singleOpt?.date),
					coverUrl: body.cover_url ?? null,
					releaseGroupMbid: body.release_group_mbid ?? null,
					editions: body.releases ?? [],
					selectedEditionMbid: body.mbid,
					media
				};
				if (!albumQuery.trim() && body.title) {
					albumQuery = body.title;
				}
				checkAllTracksInMedia(media);
				albumNowMs = Date.now();
				const totalTracks = media.reduce((sum, d) => sum + d.tracks.length, 0);
				if (totalTracks === 0) {
					albumError = 'This edition has no tracklist on MusicBrainz. Try another edition.';
				}
				return;
			}

			if (relRes.status === 404) {
				await selectReleaseGroup({ mbid: parsed.mbid, title: '', artist: '' });
				return;
			}

			const errBody = (await relRes.json().catch(() => ({}))) as { error?: string };
			if (reqId !== lookupRequestSeq) return;
			albumError = errBody.error ?? 'Could not look up that MusicBrainz ID.';
		} catch (err) {
			if (err instanceof DOMException && err.name === 'AbortError') return;
			if (reqId !== lookupRequestSeq) return;
			albumError = 'Network error while looking up MusicBrainz.';
		} finally {
			if (reqId === lookupRequestSeq) {
				releaseLoading = false;
			}
		}
	}

	async function runReleaseGroupSearch(query: string) {
		searchAbortController?.abort();
		const controller = new AbortController();
		searchAbortController = controller;
		const reqId = ++searchRequestSeq;

		searchLoading = true;
		albumError = null;

		try {
			const res = await fetch(
				`/api/v1/musicbrainz/search?type=release-group&q=${encodeURIComponent(query)}&limit=8`,
				{ signal: controller.signal }
			);
			const body = (await res.json().catch(() => ({}))) as {
				items?: MbSearchItem[];
				error?: string;
			};
			if (reqId !== searchRequestSeq) return;
			if (!res.ok) {
				albumError = body.error ?? 'MusicBrainz search failed.';
				searchResults = [];
				showSearchResults = false;
			} else {
				searchResults = body.items ?? [];
				showSearchResults = true;
				searchHasRun = true;
			}
		} catch (err) {
			if (err instanceof DOMException && err.name === 'AbortError') return;
			if (reqId !== searchRequestSeq) return;
			albumError = 'Network error while searching MusicBrainz.';
			searchResults = [];
			showSearchResults = false;
		} finally {
			if (reqId === searchRequestSeq) {
				searchLoading = false;
			}
		}
	}

	function handleAlbumSearchInput(raw: string) {
		albumQuery = raw;
		albumError = null;

		if (searchDebounceTimer) {
			clearTimeout(searchDebounceTimer);
			searchDebounceTimer = null;
		}

		const parsed = parseAlbumInput(raw);
		if (parsed.kind === 'empty') {
			searchAbortController?.abort();
			searchLoading = false;
			searchResults = [];
			showSearchResults = false;
			searchHasRun = false;
			return;
		}

		if (parsed.kind === 'unsupported_url') {
			abortPendingSearch();
			albumError = `Paste a MusicBrainz release or release-group URL (not a ${parsed.entityType} URL).`;
			showSearchResults = false;
			return;
		}

		if (parsed.kind === 'url' || parsed.kind === 'uuid') {
			searchDebounceTimer = setTimeout(() => {
				searchDebounceTimer = null;
				void lookupDirectAlbumInput(parsed);
			}, 250);
			return;
		}

		if (parsed.query.length < 2) {
			abortPendingSearch();
			searchResults = [];
			showSearchResults = false;
			searchHasRun = false;
			return;
		}

		// Debounce >= 350ms to respect MusicBrainz 1 req/sec rate limit
		searchDebounceTimer = setTimeout(() => {
			searchDebounceTimer = null;
			void runReleaseGroupSearch(parsed.query);
		}, 400);
	}

	function handleAlbumSearchKeydown(e: KeyboardEvent) {
		if (e.key !== 'Enter') return;
		e.preventDefault();
		if (searchDebounceTimer) {
			clearTimeout(searchDebounceTimer);
			searchDebounceTimer = null;
		}
		const parsed = parseAlbumInput(albumQuery);
		if (parsed.kind === 'url' || parsed.kind === 'uuid') {
			void lookupDirectAlbumInput(parsed);
		} else if (parsed.kind === 'search' && parsed.query.length >= 2) {
			void runReleaseGroupSearch(parsed.query);
		} else if (parsed.kind === 'unsupported_url') {
			albumError = `Paste a MusicBrainz release or release-group URL (not a ${parsed.entityType} URL).`;
		}
	}

	function handleChangeAlbum() {
		showSearchResults = searchResults.length > 0;
		void tick().then(() => {
			albumSearchInputEl?.focus();
			albumSearchInputEl?.select();
		});
	}

	function handleEditionChange(e: Event) {
		const select = e.currentTarget as HTMLSelectElement;
		const nextMbid = select.value;
		if (!nextMbid || !selectedAlbum || nextMbid === selectedAlbum.selectedEditionMbid) return;
		void loadReleaseTracklist(nextMbid, {
			title: selectedAlbum.title,
			artist: selectedAlbum.artist,
			artists: selectedAlbum.artists,
			year: selectedAlbum.year,
			coverUrl: selectedAlbum.coverUrl,
			releaseGroupMbid: selectedAlbum.releaseGroupMbid,
			editions: selectedAlbum.editions
		});
	}

	function toggleTrack(trackId: string, checked: boolean) {
		checkedTrackIds = { ...checkedTrackIds, [trackId]: checked };
	}

	function toggleDisc(disc: AlbumMediumGroup, checked: boolean) {
		const next = { ...checkedTrackIds };
		for (const track of disc.tracks) {
			next[track.id] = checked;
		}
		checkedTrackIds = next;
	}

	function handleAlbumAnchorModeChange(nextAnchor: AlbumAnchorMode) {
		albumAnchorMode = nextAnchor;
		albumNowMs = Date.now();
		if (nextAnchor !== 'finished_now' && !albumAnchorDateTime) {
			albumAnchorDateTime = formatLocalDateTimeInput(new Date(albumNowMs));
		}
	}

	let allTracks = $derived.by(() => {
		if (!selectedAlbum) return [] as AlbumTrackItem[];
		const list: AlbumTrackItem[] = [];
		for (const disc of selectedAlbum.media) {
			for (const track of disc.tracks) {
				list.push(track);
			}
		}
		return list;
	});

	let checkedTracks = $derived(allTracks.filter((t) => Boolean(checkedTrackIds[t.id])));

	let albumAnchorMs = $derived.by(() => {
		if (albumAnchorMode === 'finished_now') return albumNowMs;
		return parseLocalDateTimeMs(albumAnchorDateTime);
	});

	let timestampPlan = $derived(
		computeStaggeredTimestamps(checkedTracks, {
			anchorMode: albumAnchorMode,
			anchorMs: albumAnchorMs,
			nowMs: albumNowMs
		})
	);

	let exceedsTrackCap = $derived(checkedTracks.length > MAX_ALBUM_BATCH_TRACKS);

	let albumValidationError = $derived.by(() => {
		if (exceedsTrackCap) {
			const excess = checkedTracks.length - MAX_ALBUM_BATCH_TRACKS;
			return `You can log up to ${MAX_ALBUM_BATCH_TRACKS} tracks at a time. Uncheck ${excess} ${excess === 1 ? 'track' : 'tracks'} to continue.`;
		}
		if (albumAnchorMode !== 'finished_now' && !albumAnchorDateTime.trim()) {
			return 'Choose a date and time for your album listen.';
		}
		return timestampPlan.error;
	});

	let canSubmitAlbum = $derived(
		Boolean(selectedAlbum) &&
			checkedTracks.length > 0 &&
			!exceedsTrackCap &&
			!albumValidationError &&
			!releaseLoading &&
			!submitting
	);

	function buildAlbumPayload(nowOverrideMs?: number): AlbumBatchTrackPayload[] {
		if (!selectedAlbum) return [];
		const currentNow = nowOverrideMs ?? Date.now();
		const plan = computeStaggeredTimestamps(checkedTracks, {
			anchorMode: albumAnchorMode,
			anchorMs: albumAnchorMode === 'finished_now' ? currentNow : albumAnchorMs,
			nowMs: currentNow
		});
		const albumArtist = selectedAlbum.artist;
		const albumTitle = selectedAlbum.title;
		const releaseMbid = selectedAlbum.selectedEditionMbid;

		return checkedTracks.map((track) => {
			return {
				trackName: track.title,
				artistName: track.artist || albumArtist,
				albumName: albumTitle,
				albumArtist: albumArtist || undefined,
				listenedAtMs: plan.timestampsById[track.id] ?? currentNow,
				durationMs: track.durationMs,
				releaseMbid,
				recordingMbid: track.recordingMbid,
				trackMbId: track.trackMbid,
				artistMbids: track.artists,
				isrc: track.isrc
			};
		});
	}

	function discSelectionState(disc: AlbumMediumGroup): {
		checked: boolean;
		indeterminate: boolean;
		checkedCount: number;
	} {
		const total = disc.tracks.length;
		if (total === 0) return { checked: false, indeterminate: false, checkedCount: 0 };
		let count = 0;
		for (const track of disc.tracks) {
			if (checkedTrackIds[track.id]) count += 1;
		}
		return {
			checked: count === total,
			indeterminate: count > 0 && count < total,
			checkedCount: count
		};
	}

	function shouldShowTrackArtist(track: AlbumTrackItem, albumArtist: string): boolean {
		const tArtist = track.artist.trim();
		if (!tArtist) return false;
		if (!albumArtist.trim()) return true;
		return tArtist.toLowerCase() !== albumArtist.trim().toLowerCase();
	}

	let wasOpen = false;
	$effect(() => () => cancelPendingAlbumRequests());
	$effect(() => {
		const el = dialogEl;
		if (!el) return;

		if (open) {
			tzOffsetMinutes = String(new Date().getTimezoneOffset());
			albumNowMs = Date.now();
			if (!wasOpen) {
				wasOpen = true;
				mode = 'single';
				if (!inlineError) {
					visibility = defaultVisibility;
				}
			}

			if (!previouslyFocused && document.activeElement instanceof HTMLElement) {
				previouslyFocused = document.activeElement;
			}

			if (!el.open) {
				void tick().then(() => {
					if (!open || !dialogEl || dialogEl.open) return;
					dialogEl.showModal();
					const firstInput = dialogEl.querySelector<HTMLInputElement>('#manual-artist');
					firstInput?.focus();
				});
			}
		} else {
			wasOpen = false;
			cancelPendingAlbumRequests();
			inlineError = null;
			isDuplicate = false;
			if (el.open) {
				el.close();
			} else if (previouslyFocused) {
				restoreFocus();
			}
		}
	});
</script>

<dialog
	bind:this={dialogEl}
	aria-labelledby="manual-scrobble-title"
	aria-describedby="manual-scrobble-desc"
	onclose={handleDialogClose}
	onkeydown={handleKeydown}
	onclick={handleBackdropClick}
	class="fs-panel m-auto max-h-[90dvh] w-[calc(100%-2rem)] overflow-hidden border border-[var(--fs-control-border)] bg-[var(--fs-surface)] p-0 text-[var(--fs-ink)] backdrop:bg-black/70 {mode ===
	'album'
		? 'max-w-2xl'
		: 'max-w-lg'}"
>
	<div class="flex max-h-[90dvh] flex-col">
		<!-- Modal Header -->
		<div
			class="flex items-start justify-between gap-4 border-b border-[var(--fs-line)] px-6 pt-5 pb-4"
		>
			<div>
				<h2 id="manual-scrobble-title" class="fs-h2">Log a spin</h2>
				<p id="manual-scrobble-desc" class="fs-meta mt-1 text-[var(--fs-muted)]">
					Record a track or full album played on vinyl, CD, radio, or offline.
				</p>
			</div>
			<button
				type="button"
				onclick={onclose}
				disabled={submitting}
				aria-label="Close Log a spin dialog"
				class="fs-btn-ghost -mt-1 -mr-1 shrink-0 !px-2.5 !py-1.5"
			>
				✕
			</button>
		</div>

		<!-- Scrollable Modal Body -->
		<div class="flex-1 overflow-y-auto px-6 py-4">
			<!-- Mode Toggle Tabs -->
			<div
				role="tablist"
				aria-label="Logging mode"
				class="grid grid-cols-2 gap-1.5 rounded-[0.625rem] border border-[var(--fs-line)] bg-[#0d1118] p-1"
			>
				<button
					bind:this={singleTabEl}
					id="log-mode-single-tab"
					type="button"
					role="tab"
					disabled={submitting}
					aria-selected={mode === 'single'}
					aria-controls="log-mode-single-panel"
					tabindex={mode === 'single' ? 0 : -1}
					onclick={() => switchMode('single')}
					onkeydown={handleTabKeydown}
					class="fs-meta flex cursor-pointer items-center justify-center gap-2 rounded-md border px-3 py-1.5 font-medium transition-colors {mode ===
					'single'
						? 'border-[var(--fs-accent)]/50 bg-[var(--fs-accent)]/15 text-[var(--fs-accent)]'
						: 'border-transparent text-[var(--fs-muted)] hover:text-[var(--fs-ink)]'}"
				>
					<svg viewBox="0 0 20 20" fill="currentColor" class="h-4 w-4 shrink-0" aria-hidden="true">
						<path
							d="M15.75 3.1a.75.75 0 0 0-.9-.73l-7.5 1.5a.75.75 0 0 0-.6.74v7.72a2.75 2.75 0 1 0 1.5 2.45V8.36l6-1.2v3.97a2.75 2.75 0 1 0 1.5 2.45V3.1Z"
						/>
					</svg>
					<span>Single track</span>
				</button>
				<button
					bind:this={albumTabEl}
					id="log-mode-album-tab"
					type="button"
					role="tab"
					disabled={submitting}
					aria-selected={mode === 'album'}
					aria-controls="log-mode-album-panel"
					tabindex={mode === 'album' ? 0 : -1}
					onclick={() => switchMode('album')}
					onkeydown={handleTabKeydown}
					class="fs-meta flex cursor-pointer items-center justify-center gap-2 rounded-md border px-3 py-1.5 font-medium transition-colors {mode ===
					'album'
						? 'border-[var(--fs-accent)]/50 bg-[var(--fs-accent)]/15 text-[var(--fs-accent)]'
						: 'border-transparent text-[var(--fs-muted)] hover:text-[var(--fs-ink)]'}"
				>
					<svg
						viewBox="0 0 20 20"
						fill="none"
						stroke="currentColor"
						stroke-width="1.6"
						class="h-4 w-4 shrink-0"
						aria-hidden="true"
					>
						<circle cx="10" cy="10" r="7.25" />
						<circle cx="10" cy="10" r="2.25" fill="currentColor" />
					</svg>
					<span>Album</span>
				</button>
			</div>

			{#if inlineError}
				<div
					id="manual-scrobble-error"
					role={isDuplicate ? 'status' : 'alert'}
					class="fs-meta mt-4 rounded-xl border px-3.5 py-2.5 {isDuplicate
						? 'border-[var(--fs-gold)]/50 bg-[var(--fs-gold)]/10 text-[var(--fs-gold)]'
						: 'border-[var(--fs-danger)]/50 bg-[var(--fs-danger)]/10 text-[var(--fs-danger)]'}"
				>
					{inlineError}
				</div>
			{/if}

			{#if mode === 'single'}
				<!-- Single track panel -->
				<div id="log-mode-single-panel" role="tabpanel" aria-labelledby="log-mode-single-tab">
					<form
						method="POST"
						action={actionHref}
						class="mt-4 space-y-4"
						use:enhance={() => {
							submitting = true;
							inlineError = null;
							isDuplicate = false;
							tzOffsetMinutes = String(new Date().getTimezoneOffset());

							const submittedArtist = artistName.trim();
							const submittedTrack = trackName.trim();

							return async ({ result, update }) => {
								try {
									if (result.type === 'success') {
										const payload = result.data as
											{ trackName?: string; artistName?: string } | undefined;
										const loggedTrack = payload?.trackName ?? submittedTrack;
										const loggedArtist = payload?.artistName ?? submittedArtist;
										resetFormFields();
										await update({ reset: false, invalidateAll: false });
										await onrecorded({ trackName: loggedTrack, artistName: loggedArtist });
									} else if (result.type === 'failure') {
										await update({ reset: false, invalidateAll: false });
										const payload = result.data as
											{ error?: string; duplicate?: boolean } | undefined;
										const msg =
											payload?.error ?? 'Could not log spin. Check your input and try again.';
										inlineError = msg;
										isDuplicate = Boolean(payload?.duplicate);
										announceAssertive(msg);
									} else if (result.type === 'error') {
										const msg = 'Could not log spin right now. Please try again.';
										inlineError = msg;
										isDuplicate = false;
										announceAssertive(msg);
									}
								} finally {
									submitting = false;
								}
							};
						}}
					>
						<input type="hidden" name="tzOffsetMinutes" value={tzOffsetMinutes} />

						<FormField
							id="manual-artist"
							label="Artist"
							describedBy={inlineError ? 'manual-scrobble-error' : undefined}
							invalid={Boolean(inlineError) && !isDuplicate}
						>
							{#snippet children({ describedby, invalid })}
								<input
									id="manual-artist"
									name="artistName"
									type="text"
									bind:value={artistName}
									required
									maxlength="300"
									autocomplete="off"
									autocapitalize="words"
									aria-describedby={describedby}
									aria-invalid={invalid}
									placeholder="e.g. Boards of Canada"
									class="fs-input w-full"
								/>
							{/snippet}
						</FormField>

						<FormField
							id="manual-track"
							label="Track"
							describedBy={inlineError ? 'manual-scrobble-error' : undefined}
							invalid={Boolean(inlineError) && !isDuplicate}
						>
							{#snippet children({ describedby, invalid })}
								<input
									id="manual-track"
									name="trackName"
									type="text"
									bind:value={trackName}
									required
									maxlength="300"
									autocomplete="off"
									autocapitalize="sentences"
									aria-describedby={describedby}
									aria-invalid={invalid}
									placeholder="e.g. Roygbiv"
									class="fs-input w-full"
								/>
							{/snippet}
						</FormField>

						<FormField
							id="manual-album"
							label="Album (optional)"
							hint="Adding an album lets FediScrobble look up cover artwork."
							describedBy={inlineError ? 'manual-scrobble-error' : undefined}
							invalid={Boolean(inlineError) && !isDuplicate}
						>
							{#snippet children({ describedby, invalid })}
								<input
									id="manual-album"
									name="albumName"
									type="text"
									bind:value={albumName}
									maxlength="300"
									autocomplete="off"
									autocapitalize="words"
									aria-describedby={describedby}
									aria-invalid={invalid}
									placeholder="e.g. Music Has the Right to Children"
									class="fs-input w-full"
								/>
							{/snippet}
						</FormField>

						<fieldset class="space-y-2.5">
							<legend class="fs-label">When did you listen?</legend>
							<div class="grid grid-cols-2 gap-2.5">
								<label
									class="fs-meta flex cursor-pointer items-center gap-2 rounded-[0.625rem] border px-3 py-2 transition-colors {timestampMode ===
									'now'
										? 'border-[var(--fs-accent)] bg-[var(--fs-accent)]/10 text-[var(--fs-ink)]'
										: 'border-[var(--fs-control-border)] bg-[#0d1118] text-[var(--fs-muted)] hover:border-[#7c92b5]'}"
								>
									<input
										type="radio"
										name="timestampMode"
										value="now"
										checked={timestampMode === 'now'}
										onchange={() => handleTimestampModeChange('now')}
										class="accent-[var(--fs-accent)]"
									/>
									<span class="font-medium">Now</span>
								</label>
								<label
									class="fs-meta flex cursor-pointer items-center gap-2 rounded-[0.625rem] border px-3 py-2 transition-colors {timestampMode ===
									'custom'
										? 'border-[var(--fs-accent)] bg-[var(--fs-accent)]/10 text-[var(--fs-ink)]'
										: 'border-[var(--fs-control-border)] bg-[#0d1118] text-[var(--fs-muted)] hover:border-[#7c92b5]'}"
								>
									<input
										type="radio"
										name="timestampMode"
										value="custom"
										checked={timestampMode === 'custom'}
										onchange={() => handleTimestampModeChange('custom')}
										class="accent-[var(--fs-accent)]"
									/>
									<span class="font-medium">Custom time</span>
								</label>
							</div>

							{#if timestampMode === 'custom'}
								<div class="pt-1">
									<FormField
										id="manual-listened-at"
										label="Date and time"
										hint="Pick a past date and time (up to 5 minutes ahead of now)."
										describedBy={inlineError ? 'manual-scrobble-error' : undefined}
										invalid={Boolean(inlineError) && !isDuplicate}
									>
										{#snippet children({ describedby, invalid })}
											<input
												id="manual-listened-at"
												name="listenedAt"
												type="datetime-local"
												bind:value={listenedAt}
												required
												max={maxLocalDateTimeInput()}
												aria-describedby={describedby}
												aria-invalid={invalid}
												class="fs-input fs-tabular w-full"
											/>
										{/snippet}
									</FormField>
								</div>
							{/if}
						</fieldset>

						<FormField
							id="manual-visibility"
							label="Visibility"
							describedBy={inlineError ? 'manual-scrobble-error' : undefined}
							invalid={Boolean(inlineError) && !isDuplicate}
						>
							{#snippet children({ describedby, invalid })}
								<select
									id="manual-visibility"
									name="visibility"
									bind:value={visibility}
									aria-describedby={describedby}
									aria-invalid={invalid}
									class="fs-input w-full"
								>
									<option value="public">Public (club charts &amp; relay)</option>
									<option value="unlisted">
										Unlisted (profile &amp; followers — hidden from Club)
									</option>
									<option value="followers">Followers only (private)</option>
								</select>
							{/snippet}
						</FormField>

						<div
							class="flex flex-wrap items-center justify-end gap-2.5 border-t border-[var(--fs-line)] pt-4"
						>
							<button type="button" onclick={onclose} disabled={submitting} class="fs-btn-ghost">
								Cancel
							</button>
							<button type="submit" disabled={submitting} class="fs-btn-primary">
								{submitting ? 'Logging…' : 'Log spin'}
							</button>
						</div>
					</form>
				</div>
			{:else}
				<!-- Album batch panel -->
				<div
					id="log-mode-album-panel"
					role="tabpanel"
					aria-labelledby="log-mode-album-tab"
					class="mt-4 space-y-4"
				>
					<!-- Search MusicBrainz or paste URL -->
					<div class="space-y-2.5">
						<div>
							<label for="mb-album-search" class="fs-label mb-1.5">
								Search MusicBrainz or paste URL
							</label>
							<div class="relative flex items-center">
								<svg
									viewBox="0 0 20 20"
									fill="none"
									stroke="currentColor"
									stroke-width="1.75"
									class="pointer-events-none absolute left-3 h-4 w-4 text-[var(--fs-muted)]"
									aria-hidden="true"
								>
									<circle cx="9" cy="9" r="5.75" />
									<path d="M13.5 13.5L17 17" stroke-linecap="round" />
								</svg>
								<input
									bind:this={albumSearchInputEl}
									id="mb-album-search"
									type="search"
									value={albumQuery}
									oninput={(e) => handleAlbumSearchInput(e.currentTarget.value)}
									onkeydown={handleAlbumSearchKeydown}
									autocomplete="off"
									placeholder="Search album title, or paste a MusicBrainz URL / MBID"
									class="fs-input w-full !pl-9"
								/>
							</div>
						</div>

						{#if searchLoading || releaseLoading}
							<p class="fs-meta text-[var(--fs-muted)]" role="status">
								{releaseLoading
									? 'Loading album tracklist from MusicBrainz…'
									: 'Searching MusicBrainz…'}
							</p>
						{/if}

						{#if albumError}
							<div
								role="alert"
								class="fs-meta rounded-xl border border-[var(--fs-danger)]/50 bg-[var(--fs-danger)]/10 px-3.5 py-2.5 text-[var(--fs-danger)]"
							>
								{albumError}
							</div>
						{/if}

						<!-- Search Results List -->
						{#if showSearchResults && !searchLoading}
							{#if searchResults.length > 0}
								<ul
									aria-label="MusicBrainz album search results"
									class="max-h-56 divide-y divide-[var(--fs-line)] overflow-y-auto rounded-[0.625rem] border border-[var(--fs-line)] bg-[#0d1118]"
								>
									{#each searchResults as item (item.mbid)}
										<li>
											<button
												type="button"
												onclick={() => void selectReleaseGroup(item)}
												class="flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-[var(--fs-surface-raised)]"
											>
												<AlbumArt
													src={item.cover_url ?? null}
													seed={`${item.artist}-${item.title}`}
													sizeClass="h-10 w-10"
													roundedClass="rounded-md"
												/>
												<div class="min-w-0 flex-1">
													<div class="fs-body truncate font-medium text-[var(--fs-ink)]">
														{item.title}
													</div>
													<div class="fs-meta truncate text-[var(--fs-muted)]">
														{item.artist}
														{#if item.release_year}
															· <span class="fs-tabular">{item.release_year}</span>
														{/if}
													</div>
												</div>
											</button>
										</li>
									{/each}
								</ul>
							{:else if searchHasRun}
								<p class="fs-meta text-[var(--fs-muted)]" role="status">
									No MusicBrainz albums matched "{albumQuery.trim()}".
								</p>
							{/if}
						{/if}

						<!-- Compact Selected Album Card -->
						{#if selectedAlbum}
							<div
								class="flex flex-wrap items-center justify-between gap-3 rounded-[0.625rem] border border-[var(--fs-line)] bg-[var(--fs-surface-raised)] p-3 sm:flex-nowrap"
							>
								<div class="flex min-w-0 items-center gap-3">
									<AlbumArt
										src={selectedAlbum.coverUrl}
										alt={`${selectedAlbum.title} cover`}
										seed={`${selectedAlbum.artist}-${selectedAlbum.title}`}
										sizeClass="h-12 w-12"
										roundedClass="rounded-lg"
									/>
									<div class="min-w-0">
										<div class="fs-body truncate font-semibold text-[var(--fs-ink)]">
											{selectedAlbum.title}
										</div>
										<div class="fs-meta truncate text-[var(--fs-muted)]">
											{selectedAlbum.artist}
											{#if selectedAlbum.year}
												· <span class="fs-tabular">{selectedAlbum.year}</span>
											{/if}
										</div>
									</div>
								</div>
								<div class="flex shrink-0 flex-wrap items-center gap-2">
									<button
										type="button"
										onclick={handleChangeAlbum}
										disabled={submitting || releaseLoading}
										class="fs-btn-ghost !px-2.5 !py-1.5 !text-[0.8125rem]"
									>
										Change
									</button>
									{#if selectedAlbum.editions.length > 1}
										<select
											aria-label="Edition"
											value={selectedAlbum.selectedEditionMbid ?? ''}
											onchange={handleEditionChange}
											disabled={submitting || releaseLoading}
											class="fs-input fs-tabular max-w-[14rem] !py-1.5 !text-[0.8125rem]"
										>
											{#each selectedAlbum.editions as edition (edition.mbid)}
												<option value={edition.mbid}>
													{formatEditionLabel(edition)}
												</option>
											{/each}
										</select>
									{:else if selectedAlbum.editions.length === 1}
										<span
											class="fs-meta fs-tabular rounded-md border border-[var(--fs-line)] bg-[#0d1118] px-2.5 py-1 text-[var(--fs-muted)]"
										>
											{formatEditionLabel(selectedAlbum.editions[0])}
										</span>
									{/if}
								</div>
							</div>
						{/if}
					</div>

					<!-- Tracklist & Batch Submission Form -->
					{#if selectedAlbum && allTracks.length > 0}
						<form
							method="POST"
							action={albumActionHref}
							class="space-y-4"
							use:enhance={({ formData }) => {
								submitting = true;
								inlineError = null;
								isDuplicate = false;
								albumNowMs = Date.now();
								tzOffsetMinutes = String(new Date().getTimezoneOffset());

								const payload = buildAlbumPayload(albumNowMs);
								formData.set('tracks', JSON.stringify(payload));
								formData.set('albumName', selectedAlbum?.title ?? '');
								formData.set('albumArtist', selectedAlbum?.artist ?? '');
								formData.set('releaseMbid', selectedAlbum?.selectedEditionMbid ?? '');
								formData.set('visibility', visibility);
								formData.set('tzOffsetMinutes', tzOffsetMinutes);

								const submittedAlbumTitle = selectedAlbum?.title ?? '';

								return async ({ result, update }) => {
									try {
										if (result.type === 'success') {
											const data = result.data as
												{ recorded?: number; duplicates?: number; albumName?: string } | undefined;
											const recorded = data?.recorded ?? payload.length;
											const duplicates = data?.duplicates ?? 0;
											const albumTitle = data?.albumName ?? submittedAlbumTitle;
											resetAlbumState();
											await update({ reset: false, invalidateAll: false });
											await onalbumrecorded({
												recorded,
												duplicates,
												albumName: albumTitle
											});
										} else if (result.type === 'failure') {
											await update({ reset: false, invalidateAll: false });
											const data = result.data as { error?: string } | undefined;
											const msg =
												data?.error ??
												'Could not log album tracks. Check your selection and try again.';
											inlineError = msg;
											isDuplicate = false;
											announceAssertive(msg);
										} else if (result.type === 'error') {
											const msg = 'Could not log album tracks right now. Please try again.';
											inlineError = msg;
											isDuplicate = false;
											announceAssertive(msg);
										}
									} finally {
										submitting = false;
									}
								};
							}}
						>
							<input type="hidden" name="tracks" value="" />
							<input type="hidden" name="albumName" value={selectedAlbum.title} />
							<input type="hidden" name="albumArtist" value={selectedAlbum.artist} />
							<input
								type="hidden"
								name="releaseMbid"
								value={selectedAlbum.selectedEditionMbid ?? ''}
							/>
							<input type="hidden" name="tzOffsetMinutes" value={tzOffsetMinutes} />

							<!-- Tracklist Container -->
							<div
								class="overflow-hidden rounded-[0.625rem] border border-[var(--fs-line)] bg-[#0d1118]"
							>
								{#if selectedAlbum.media.length > 1}
									<div
										class="flex items-center justify-between border-b border-[var(--fs-line)] bg-[var(--fs-surface-raised)] px-3.5 py-2"
									>
										<span class="fs-meta font-medium text-[var(--fs-muted)]">
											{selectedAlbum.media.length} discs · {allTracks.length} tracks
										</span>
										<span class="fs-meta fs-tabular font-medium text-[var(--fs-accent)]">
											{checkedTracks.length} selected · {formatTotalDuration(
												timestampPlan.totalDurationMs
											)}
										</span>
									</div>
								{/if}

								<div class="max-h-60 overflow-y-auto">
									{#each selectedAlbum.media as disc, dIdx (`${disc.position}-${dIdx}`)}
										{@const discState = discSelectionState(disc)}
										<div
											class="sticky top-0 z-10 flex items-center justify-between border-y border-[var(--fs-line)] bg-[var(--fs-surface-raised)] px-3.5 py-2 first:border-t-0"
										>
											<label class="flex cursor-pointer items-center gap-2.5">
												<input
													type="checkbox"
													checked={discState.checked}
													indeterminate={discState.indeterminate}
													onchange={(e) => toggleDisc(disc, e.currentTarget.checked)}
													class="h-4 w-4 cursor-pointer rounded accent-[var(--fs-accent)]"
												/>
												<span class="fs-meta font-medium text-[var(--fs-ink)]">
													Disc {disc.position}
													{#if disc.format}
														· {disc.format}
													{/if}
													{#if disc.title}
														— {disc.title}
													{/if}
													({disc.tracks.length}
													{disc.tracks.length === 1 ? 'track' : 'tracks'})
												</span>
											</label>
											{#if selectedAlbum.media.length === 1}
												<span class="fs-meta fs-tabular font-medium text-[var(--fs-accent)]">
													{checkedTracks.length} selected · {formatTotalDuration(
														timestampPlan.totalDurationMs
													)}
												</span>
											{:else}
												<span class="fs-meta fs-tabular text-[var(--fs-muted)]">
													{discState.checkedCount}/{disc.tracks.length}
												</span>
											{/if}
										</div>

										<div class="divide-y divide-[var(--fs-line)]/60">
											{#each disc.tracks as track (track.id)}
												{@const isChecked = Boolean(checkedTrackIds[track.id])}
												{@const listenTs = timestampPlan.timestampsById[track.id]}
												<label
													class="flex cursor-pointer items-center justify-between gap-3 px-3.5 py-2 transition-colors hover:bg-[var(--fs-surface-raised)]/60 {isChecked
														? ''
														: 'opacity-55'}"
												>
													<div class="flex min-w-0 items-center gap-3">
														<input
															type="checkbox"
															checked={isChecked}
															onchange={(e) => toggleTrack(track.id, e.currentTarget.checked)}
															class="h-4 w-4 shrink-0 cursor-pointer rounded accent-[var(--fs-accent)]"
														/>
														<span class="fs-meta fs-tabular w-6 shrink-0 text-[var(--fs-muted)]">
															{track.number.padStart(2, '0')}
														</span>
														<div class="min-w-0">
															<div class="fs-body truncate text-[var(--fs-ink)]">{track.title}</div>
															{#if shouldShowTrackArtist(track, selectedAlbum.artist)}
																<div class="fs-meta truncate text-[var(--fs-muted)]">
																	{track.artist}
																</div>
															{/if}
														</div>
													</div>
													<div class="fs-tabular flex shrink-0 items-center gap-4">
														<span
															class="fs-meta text-[var(--fs-muted)]"
															title={track.durationMs === null
																? 'Duration unknown (using 3:00 fallback for timestamps)'
																: undefined}
														>
															{formatTrackDuration(track.durationMs)}
														</span>
														<span class="fs-meta w-16 text-right text-[var(--fs-muted)]">
															{isChecked ? formatListenClockTime(listenTs) : '—'}
														</span>
													</div>
												</label>
											{/each}
										</div>
									{/each}
								</div>
							</div>

							<!-- Footer Controls: When did you listen? & Visibility -->
							<div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
								<div>
									<span class="fs-label mb-1.5">When did you listen?</span>
									<div
										role="group"
										aria-label="Album listen time anchor"
										class="grid grid-cols-3 gap-1 rounded-[0.625rem] border border-[var(--fs-line)] bg-[#0d1118] p-1"
									>
										<button
											type="button"
											disabled={submitting}
											aria-pressed={albumAnchorMode === 'finished_now'}
											onclick={() => handleAlbumAnchorModeChange('finished_now')}
											class="cursor-pointer rounded-md border px-1.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors {albumAnchorMode ===
											'finished_now'
												? 'border-[var(--fs-accent)]/50 bg-[var(--fs-accent)]/15 text-[var(--fs-accent)]'
												: 'border-transparent text-[var(--fs-muted)] hover:text-[var(--fs-ink)]'}"
										>
											Finished now
										</button>
										<button
											type="button"
											disabled={submitting}
											aria-pressed={albumAnchorMode === 'started_at'}
											onclick={() => handleAlbumAnchorModeChange('started_at')}
											class="cursor-pointer rounded-md border px-1.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors {albumAnchorMode ===
											'started_at'
												? 'border-[var(--fs-accent)]/50 bg-[var(--fs-accent)]/15 text-[var(--fs-accent)]'
												: 'border-transparent text-[var(--fs-muted)] hover:text-[var(--fs-ink)]'}"
										>
											Started at
										</button>
										<button
											type="button"
											disabled={submitting}
											aria-pressed={albumAnchorMode === 'finished_at'}
											onclick={() => handleAlbumAnchorModeChange('finished_at')}
											class="cursor-pointer rounded-md border px-1.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors {albumAnchorMode ===
											'finished_at'
												? 'border-[var(--fs-accent)]/50 bg-[var(--fs-accent)]/15 text-[var(--fs-accent)]'
												: 'border-transparent text-[var(--fs-muted)] hover:text-[var(--fs-ink)]'}"
										>
											Finished at
										</button>
									</div>

									{#if albumAnchorMode !== 'finished_now'}
										<div class="mt-2.5">
											<label for="album-anchor-datetime" class="fs-label mb-1">
												{albumAnchorMode === 'started_at'
													? 'Start date and time'
													: 'Finish date and time'}
											</label>
											<input
												id="album-anchor-datetime"
												type="datetime-local"
												bind:value={albumAnchorDateTime}
												max={maxLocalDateTimeInput()}
												required
												aria-invalid={Boolean(albumValidationError)}
												aria-describedby={albumValidationError
													? 'album-validation-error'
													: undefined}
												class="fs-input fs-tabular w-full"
											/>
										</div>
									{/if}
								</div>

								<div>
									<label for="album-visibility" class="fs-label mb-1.5">Visibility</label>
									<select
										id="album-visibility"
										name="visibility"
										bind:value={visibility}
										class="fs-input w-full"
									>
										<option value="public">Public (club charts &amp; relay)</option>
										<option value="unlisted">
											Unlisted (profile &amp; followers — hidden from Club)
										</option>
										<option value="followers">Followers only (private)</option>
									</select>
								</div>
							</div>

							{#if albumValidationError}
								<div
									id="album-validation-error"
									role="alert"
									class="fs-meta rounded-xl border border-[var(--fs-danger)]/50 bg-[var(--fs-danger)]/10 px-3.5 py-2.5 text-[var(--fs-danger)]"
								>
									{albumValidationError}
								</div>
							{/if}

							<!-- Bottom Action Bar -->
							<div
								class="flex flex-wrap items-center justify-end gap-2.5 border-t border-[var(--fs-line)] pt-4"
							>
								<button type="button" onclick={onclose} disabled={submitting} class="fs-btn-ghost">
									Cancel
								</button>
								<button type="submit" disabled={!canSubmitAlbum} class="fs-btn-primary fs-tabular">
									{#if submitting}
										Logging…
									{:else}
										Log {checkedTracks.length}
										{checkedTracks.length === 1 ? 'track' : 'tracks'}
									{/if}
								</button>
							</div>
						</form>
					{:else if !selectedAlbum && !releaseLoading && !searchLoading && !showSearchResults}
						<div
							class="rounded-[0.625rem] border border-dashed border-[var(--fs-line)] bg-[#0d1118]/60 px-4 py-8 text-center"
						>
							<p class="fs-body text-[var(--fs-ink)]">Find an album to log in one batch</p>
							<p class="fs-meta mt-1 text-[var(--fs-muted)]">
								Search MusicBrainz by album title, or paste a MusicBrainz release / release-group
								URL or UUID.
							</p>
						</div>
						<div
							class="flex flex-wrap items-center justify-end gap-2.5 border-t border-[var(--fs-line)] pt-4"
						>
							<button type="button" onclick={onclose} disabled={submitting} class="fs-btn-ghost">
								Cancel
							</button>
						</div>
					{/if}
				</div>
			{/if}
		</div>
	</div>
</dialog>
