<script lang="ts">
	import { tick } from 'svelte';
	import { enhance } from '$app/forms';
	import { goto, invalidateAll, replaceState } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import AlbumArt from '#lib/components/AlbumArt.svelte';
	import CollagePreview from '#lib/components/CollagePreview.svelte';
	import FormField from '#lib/components/FormField.svelte';
	import InlineScrobbleEditor from '#lib/components/InlineScrobbleEditor.svelte';
	import LibraryEntityPicker from '#lib/components/LibraryEntityPicker.svelte';
	import ListeningActivityChart from '#lib/components/ListeningActivityChart.svelte';
	import ManualScrobbleModal from '#lib/components/ManualScrobbleModal.svelte';
	import ObsessionCard from '#lib/components/ObsessionCard.svelte';
	import ObsessionModal from '#lib/components/ObsessionModal.svelte';
	import ProfileSectionTabs from '#lib/components/ProfileSectionTabs.svelte';
	import StatusBanner from '#lib/components/StatusBanner.svelte';
	import ToggleButton from '#lib/components/ToggleButton.svelte';
	import TopChartDrawer from '#lib/components/TopChartDrawer.svelte';
	import { announceAssertive, announcePolite } from '#lib/announcer.svelte';
	import { formatAlbumBatchSummary } from '#lib/album-batch';
	import type { CatalogEntitySelection } from '#lib/curation';
	import { albumHref, artistHref, formatUtcTimestamp, trackHref } from '#lib/entity-urls';
	import { createFocusRegistry, focusAfterRemoval } from '#lib/focus';
	import { formatScrobbleSource } from '#lib/format-source';
	import {
		formatDateRangeChip,
		type ActivityBucket,
		type ProfileChartCategory
	} from '#lib/listening-activity';
	import {
		isFeaturedMirrorOfObsession,
		isSameObsessionTrack,
		type ObsessionTrackInput,
		type ObsessionView
	} from '#lib/obsession';
	import { getProfileBasePath } from '#lib/profile-navigation';
	import { buildBulkEditUpdatePayload } from '#lib/scrobble-edit';
	import { STATS_PERIODS } from '#lib/stats-period';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form?: ActionData } = $props();

	let showPinFeatured = $state(false);
	let featType = $state<'album' | 'track' | 'artist'>('album');
	let featSelected = $state<CatalogEntitySelection | null>(null);
	let featSearchQuery = $state('');
	let featCustomMode = $state(false);
	let featTitle = $state('');
	let featArtist = $state('');
	let featNote = $state('');
	let featAction = $state<'save' | 'clear' | null>(null);
	let featSaving = $derived(featAction !== null);
	let canSaveFeatured = $derived(
		featCustomMode ? Boolean(featTitle.trim()) : Boolean(featSelected)
	);
	let featError = $state<string | null>(null);

	let sharingKey = $state<string | null>(null);
	let shareStatus = $state<{ text: string; isError: boolean } | null>(null);
	let alsoPostMastodon = $state(false);
	let spinMastodonMode = $state<'boost' | 'native'>('boost');

	let lovingKey = $state<string | null>(null);
	let deletingKey = $state<string | null>(null);
	let confirmDeleteId = $state<string | null>(null);
	let editingId = $state<string | null>(null);
	let savingEditId = $state<string | null>(null);
	let editTrack = $state('');
	let editArtist = $state('');
	let editAlbum = $state('');
	let editAlbumArtist = $state('');
	let editRecordingMbid = $state('');
	let editReleaseMbid = $state('');
	let editIsrc = $state('');
	let editApplyToMatching = $state(false);
	let editRememberRule = $state(false);
	let editError = $state<string | null>(null);
	let spinActionStatus = $state<{ text: string; isError: boolean } | null>(null);

	let selectedIds = $state<string[]>([]);
	let bulkConfirmDelete = $state(false);
	let bulkDeleting = $state(false);
	let bulkEditOpen = $state(false);
	let bulkEditing = $state(false);
	let bulkEditTrack = $state('');
	let bulkEditArtist = $state('');
	let bulkEditAlbum = $state('');
	let bulkEditAlbumArtist = $state('');
	let bulkEditRecordingMbid = $state('');
	let bulkEditReleaseMbid = $state('');
	let bulkEditIsrc = $state('');
	let bulkRememberRule = $state(false);
	let bulkError = $state<string | null>(null);

	let pageScrobbleIds = $derived(data.stats.recentScrobbles.map((item) => item.id));
	let pageScrobbleIdSet = $derived(new Set(pageScrobbleIds));
	let visibleSelectedIds = $derived(selectedIds.filter((id) => pageScrobbleIdSet.has(id)));
	let selectedSet = $derived(new Set(visibleSelectedIds));
	let selectedCount = $derived(visibleSelectedIds.length);
	let allOnPageSelected = $derived(
		pageScrobbleIds.length > 0 && selectedCount === pageScrobbleIds.length
	);
	let someOnPageSelected = $derived(selectedCount > 0);
	let bulkEditHasTextField = $derived(
		Boolean(
			bulkEditTrack.trim() ||
			bulkEditArtist.trim() ||
			bulkEditAlbum.trim() ||
			bulkEditAlbumArtist.trim()
		)
	);
	let selectedShareMatchingTrack = $derived.by(() => {
		if (visibleSelectedIds.length === 0) return false;
		const selectedRows = data.stats.recentScrobbles.filter((item) => selectedSet.has(item.id));
		if (selectedRows.length === 0) return false;
		const firstArtist = selectedRows[0].artistName.trim().toLowerCase();
		const firstTrack = selectedRows[0].trackName.trim().toLowerCase();
		return selectedRows.every(
			(row) =>
				row.artistName.trim().toLowerCase() === firstArtist &&
				row.trackName.trim().toLowerCase() === firstTrack
		);
	});
	let bulkLinkerInitialQuery = $derived.by(() => {
		const typedQuery = selectedShareMatchingTrack
			? `${bulkEditArtist} ${bulkEditTrack}`.trim()
			: `${bulkEditArtist} ${bulkEditAlbum}`.trim();
		if (typedQuery) return typedQuery;
		const firstSelected = data.stats.recentScrobbles.find((item) => selectedSet.has(item.id));
		if (!firstSelected) return '';
		return selectedShareMatchingTrack
			? `${firstSelected.artistName} ${firstSelected.trackName}`.trim()
			: `${firstSelected.artistName} ${firstSelected.albumName}`.trim();
	});
	let bulkRememberRuleDisabledReason = $derived.by(() => {
		if (!selectedShareMatchingTrack) {
			return 'Unavailable across mixed tracks — select spins of the same artist and track to save a reusable rule.';
		}
		if (!bulkEditHasTextField) {
			return 'Enter a track, artist, album, or album artist change to save a reusable rule.';
		}
		return null;
	});

	let manualScrobbleOpen = $state(false);
	let dismissedAutoOpen = $state(false);
	let manualScrobbleTriggerEl = $state<HTMLElement | null>(null);

	let manualFormError = $derived(
		form && form.action === 'addScrobble' && 'error' in form && typeof form.error === 'string'
			? form.error
			: null
	);
	let manualFormDuplicate = $derived(
		Boolean(form && form.action === 'addScrobble' && 'duplicate' in form && form.duplicate)
	);
	let manualFormValues = $derived(
		form && form.action === 'addScrobble' && 'values' in form && form.values ? form.values : null
	);
	let isManualScrobbleOpen = $derived(
		data.isOwner &&
			(manualScrobbleOpen ||
				(!dismissedAutoOpen &&
					(page.url.searchParams.get('log') === '1' || Boolean(manualFormError))))
	);

	function openManualScrobble(trigger?: HTMLElement | null) {
		manualScrobbleTriggerEl = trigger ?? null;
		dismissedAutoOpen = false;
		manualScrobbleOpen = true;
		spinActionStatus = null;
	}

	function closeManualScrobble() {
		manualScrobbleOpen = false;
		dismissedAutoOpen = true;
		if (typeof window !== 'undefined' && page.url.searchParams.has('log')) {
			const nextUrl = new URL(page.url.href);
			nextUrl.searchParams.delete('log');
			// eslint-disable-next-line svelte/no-navigation-without-resolve
			void replaceState(nextUrl.pathname + nextUrl.search + nextUrl.hash, page.state);
		}
	}

	async function handleManualScrobbleRecorded(payload: { trackName: string; artistName: string }) {
		closeManualScrobble();
		const msg = `Logged ${payload.trackName} by ${payload.artistName}.`;
		spinActionStatus = { text: msg, isError: false };
		await invalidateAll();
	}

	async function handleAlbumScrobblesRecorded(payload: {
		recorded: number;
		duplicates: number;
		albumName?: string;
	}) {
		closeManualScrobble();
		const msg = formatAlbumBatchSummary(payload.recorded, payload.duplicates, payload.albumName);
		spinActionStatus = { text: msg, isError: false };
		announceAssertive(msg);
		await invalidateAll();
	}

	const deleteButtonEls = createFocusRegistry<HTMLButtonElement>();
	const editButtonEls = createFocusRegistry<HTMLButtonElement>();
	const rotationRemoveEls = createFocusRegistry<HTMLButtonElement>();
	let featuredTriggerEl = $state<HTMLButtonElement | null>(null);
	let featTypeEl = $state<HTMLSelectElement | null>(null);
	let rotationHeadingEl = $state<HTMLHeadingElement | null>(null);
	let cancelDeleteBtn = $state<HTMLButtonElement | null>(null);
	let editTrackInputEl = $state<HTMLInputElement | null>(null);
	let editArtistInputEl = $state<HTMLInputElement | null>(null);
	let recentSpinsHeadingEl = $state<HTMLHeadingElement | null>(null);
	let selectAllCheckboxEl = $state<HTMLInputElement | null>(null);
	let bulkEditTriggerEl = $state<HTMLButtonElement | null>(null);
	let bulkDeleteTriggerEl = $state<HTMLButtonElement | null>(null);
	let bulkCancelDeleteBtnEl = $state<HTMLButtonElement | null>(null);
	let bulkEditTrackInputEl = $state<HTMLInputElement | null>(null);

	const registerDeleteButton = deleteButtonEls.register;
	const registerEditButton = editButtonEls.register;

	function resetBulkForms() {
		bulkConfirmDelete = false;
		bulkEditOpen = false;
		bulkEditTrack = '';
		bulkEditArtist = '';
		bulkEditAlbum = '';
		bulkEditAlbumArtist = '';
		bulkEditRecordingMbid = '';
		bulkEditReleaseMbid = '';
		bulkEditIsrc = '';
		bulkRememberRule = false;
		bulkError = null;
	}

	function clearSelection(options?: { restoreFocus?: boolean }) {
		selectedIds = [];
		resetBulkForms();
		if (options?.restoreFocus) {
			void tick().then(() => {
				selectAllCheckboxEl?.focus();
			});
		}
	}

	function toggleSelectRow(id: string) {
		if (selectedSet.has(id)) {
			selectedIds = visibleSelectedIds.filter((entry) => entry !== id);
		} else {
			selectedIds = [...visibleSelectedIds, id];
		}
		if (selectedIds.length === 0) {
			resetBulkForms();
		} else {
			bulkError = null;
		}
	}

	function toggleSelectAllOnPage() {
		if (allOnPageSelected) {
			clearSelection();
		} else {
			selectedIds = [...pageScrobbleIds];
			bulkError = null;
		}
	}

	async function openBulkDeleteConfirm() {
		editingId = null;
		editError = null;
		confirmDeleteId = null;
		bulkEditOpen = false;
		bulkError = null;
		spinActionStatus = null;
		bulkConfirmDelete = true;
		await tick();
		if (bulkConfirmDelete) {
			bulkCancelDeleteBtnEl?.focus();
		}
	}

	async function cancelBulkDeleteConfirm() {
		bulkConfirmDelete = false;
		bulkError = null;
		await tick();
		bulkDeleteTriggerEl?.focus();
	}

	function handleBulkDeleteConfirmKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape' && !bulkDeleting) {
			e.preventDefault();
			void cancelBulkDeleteConfirm();
		}
	}

	async function submitBulkDelete() {
		if (bulkDeleting) return;
		const ids = [...visibleSelectedIds];
		if (ids.length === 0) return;
		if (ids.length > 200) {
			const msg = 'At most 200 scrobbles can be deleted in one batch.';
			bulkError = msg;
			announceAssertive(msg);
			return;
		}
		bulkDeleting = true;
		bulkError = null;
		spinActionStatus = null;
		let deletedCount: number | null = null;
		try {
			const res = await fetch('/api/scrobbles/bulk-delete', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ scrobble_ids: ids })
			});
			const body = (await res.json().catch(() => ({}))) as {
				deleted?: number;
				error?: string;
			};
			if (!res.ok) {
				const msg = body.error ?? `Could not delete selected spins (${res.status}).`;
				bulkError = msg;
				announceAssertive(msg);
				return;
			}
			deletedCount = typeof body.deleted === 'number' ? body.deleted : ids.length;
			clearSelection();
			const msg = `Deleted ${deletedCount} ${deletedCount === 1 ? 'spin' : 'spins'} from listening history.`;
			spinActionStatus = { text: msg, isError: false };
			announcePolite(msg);
			await invalidateAll();
		} catch (err) {
			const msg = err instanceof Error ? err.message : 'Network error while deleting spins.';
			bulkError = msg;
			announceAssertive(msg);
		} finally {
			bulkDeleting = false;
		}

		if (deletedCount !== null) {
			await tick();
			recentSpinsHeadingEl?.focus();
		}
	}

	async function toggleBulkEdit() {
		if (bulkEditOpen) {
			await cancelBulkEdit();
			return;
		}
		editingId = null;
		editError = null;
		confirmDeleteId = null;
		bulkConfirmDelete = false;
		bulkError = null;
		spinActionStatus = null;
		bulkEditOpen = true;
		await tick();
		if (bulkEditOpen) {
			bulkEditTrackInputEl?.focus();
		}
	}

	async function cancelBulkEdit() {
		bulkEditOpen = false;
		bulkError = null;
		await tick();
		bulkEditTriggerEl?.focus();
	}

	async function submitBulkEdit(e: SubmitEvent) {
		e.preventDefault();
		if (bulkEditing) return;
		const ids = [...visibleSelectedIds];
		if (ids.length === 0) return;
		if (ids.length > 500) {
			const msg = 'At most 500 scrobbles can be edited in one batch.';
			bulkError = msg;
			announceAssertive(msg);
			return;
		}

		const updatePayload = buildBulkEditUpdatePayload(
			{
				track: bulkEditTrack,
				artist: bulkEditArtist,
				album: bulkEditAlbum,
				albumArtist: bulkEditAlbumArtist,
				recordingMbid: bulkEditRecordingMbid,
				releaseMbid: bulkEditReleaseMbid,
				isrc: bulkEditIsrc
			},
			{ allowTrackSpecificCatalogIds: selectedShareMatchingTrack }
		);

		if (Object.keys(updatePayload).length === 0) {
			const msg = 'Enter at least one field to update.';
			bulkError = msg;
			announceAssertive(msg);
			return;
		}

		bulkEditing = true;
		bulkError = null;
		spinActionStatus = null;
		let updatedCount: number | null = null;
		try {
			const res = await fetch('/api/scrobbles/bulk-edit', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					match: { scrobble_ids: ids },
					update: updatePayload,
					remember_rule: selectedShareMatchingTrack && bulkEditHasTextField && bulkRememberRule
				})
			});
			const body = (await res.json().catch(() => ({}))) as {
				updated?: number;
				rule_id?: string | null;
				error?: string;
			};
			if (!res.ok) {
				const msg = body.error ?? `Could not update selected spins (${res.status}).`;
				bulkError = msg;
				announceAssertive(msg);
				if (res.status === 422) {
					await invalidateAll();
				}
				return;
			}
			updatedCount = typeof body.updated === 'number' ? body.updated : ids.length;
			const ruleSuffix = body.rule_id ? ' Edit rule saved.' : '';
			const msg = `Updated ${updatedCount} ${updatedCount === 1 ? 'spin' : 'spins'}.${ruleSuffix}`;
			clearSelection();
			spinActionStatus = { text: msg, isError: false };
			announcePolite(msg);
			await invalidateAll();
		} catch (err) {
			const msg = err instanceof Error ? err.message : 'Network error while updating spins.';
			bulkError = msg;
			announceAssertive(msg);
		} finally {
			bulkEditing = false;
		}

		if (updatedCount !== null) {
			await tick();
			recentSpinsHeadingEl?.focus();
		}
	}

	async function openDeleteConfirm(id: string) {
		editingId = null;
		editError = null;
		bulkConfirmDelete = false;
		bulkEditOpen = false;
		confirmDeleteId = id;
		spinActionStatus = null;
		await tick();
		if (confirmDeleteId === id) {
			cancelDeleteBtn?.focus();
		}
	}

	async function cancelDeleteConfirm(id: string) {
		confirmDeleteId = null;
		await tick();
		deleteButtonEls.get(id)?.focus();
	}

	async function openEdit(item: {
		id: string;
		trackName: string;
		artistName: string;
		albumName: string;
		albumArtist?: string | null;
		recordingMbid?: string | null;
		releaseMbid?: string | null;
		isrc?: string | null;
	}) {
		if (editingId === item.id) {
			await cancelEdit(item.id);
			return;
		}
		confirmDeleteId = null;
		bulkConfirmDelete = false;
		bulkEditOpen = false;
		editingId = item.id;
		editTrack = item.trackName;
		editArtist = item.artistName;
		editAlbum = item.albumName;
		editAlbumArtist = item.albumArtist ?? '';
		editRecordingMbid = item.recordingMbid ?? '';
		editReleaseMbid = item.releaseMbid ?? '';
		editIsrc = item.isrc ?? '';
		editApplyToMatching = false;
		editRememberRule = false;
		editError = null;
		spinActionStatus = null;
		await tick();
		if (editingId === item.id) {
			editTrackInputEl?.focus();
		}
	}

	async function cancelEdit(id: string) {
		editingId = null;
		editError = null;
		await tick();
		editButtonEls.get(id)?.focus();
	}

	let collageSize = $state<3 | 4 | 5>(3);
	let collageLabels = $state(true);

	let rotSelected = $state<CatalogEntitySelection | null>(null);
	let rotSearchQuery = $state('');
	let rotCustomMode = $state(false);
	let rotArtist = $state('');
	let rotAlbum = $state('');
	let rotNote = $state('');
	let rotSaving = $state(false);
	let canAddRotation = $derived(
		rotCustomMode ? Boolean(rotArtist.trim() && rotAlbum.trim()) : Boolean(rotSelected)
	);
	let removingRotationId = $state<string | null>(null);
	let rotMsg = $state<{ text: string; isError: boolean } | null>(null);

	let followBusy = $state(false);
	let followError = $state<string | null>(null);

	let activeObsessionOverride = $state<ObsessionView | null | undefined>(undefined);
	let obsessionStatus = $state<string | null>(null);
	let obsessionModalOpen = $state(false);
	let obsessionModalTrack = $state<ObsessionTrackInput | null>(null);
	let obsessionTriggerEl = $state<HTMLElement | null>(null);

	let displayedActiveObsession = $derived<ObsessionView | null>(
		activeObsessionOverride !== undefined ? activeObsessionOverride : data.activeObsession
	);
	let showFeaturedPin = $derived(
		Boolean(data.featured && !isFeaturedMirrorOfObsession(data.featured, displayedActiveObsession))
	);

	function openObsessionModal(track: ObsessionTrackInput, trigger?: HTMLElement | null) {
		obsessionModalTrack = track;
		obsessionTriggerEl = trigger ?? null;
		obsessionModalOpen = true;
	}

	async function handleObsessionSaved(saved: ObsessionView) {
		const wasSameTrack = isSameObsessionTrack(displayedActiveObsession, saved);
		activeObsessionOverride = saved;
		obsessionStatus = wasSameTrack
			? `Updated obsession for ${saved.track} by ${saved.artist}.`
			: `Set ${saved.track} by ${saved.artist} as your current obsession for 7 days.`;
		try {
			await invalidateAll();
			activeObsessionOverride = undefined;
		} catch {
			// Keep optimistic state until the next navigation/reload
		}
	}

	async function handleObsessionCleared() {
		const previous = displayedActiveObsession;
		activeObsessionOverride = null;
		obsessionStatus = previous
			? `Ended obsession for ${previous.track} by ${previous.artist}. It is now in your obsession history.`
			: 'Ended your current obsession.';
		try {
			await invalidateAll();
			activeObsessionOverride = undefined;
		} catch {
			// Keep optimistic ended state until the next navigation/reload
		}
	}

	async function handleObsessionEnded(ended: ObsessionView) {
		activeObsessionOverride = null;
		obsessionStatus = `Ended obsession for ${ended.track} by ${ended.artist}. It is now in your obsession history.`;
		try {
			await invalidateAll();
			activeObsessionOverride = undefined;
		} catch {
			// Keep optimistic ended state until the next navigation/reload
		}
	}

	let chartDrawerCategory = $state<ProfileChartCategory | null>(null);
	let chartDrawerTriggerEl = $state<HTMLElement | null>(null);

	function openChartDrawer(category: ProfileChartCategory, trigger?: HTMLElement | null) {
		chartDrawerTriggerEl = trigger ?? null;
		chartDrawerCategory = category;
	}

	function closeChartDrawer() {
		chartDrawerCategory = null;
	}

	let lastProfileId = $state<string | null>(null);
	$effect(() => {
		if (lastProfileId !== data.profile.actorId) {
			lastProfileId = data.profile.actorId;
			showPinFeatured = false;
			shareStatus = null;
			spinActionStatus = null;
			confirmDeleteId = null;
			editingId = null;
			savingEditId = null;
			editError = null;
			clearSelection();
			manualScrobbleOpen = false;
			dismissedAutoOpen = false;
			featError = null;
			rotMsg = null;
			followError = null;
			activeObsessionOverride = undefined;
			obsessionStatus = null;
			obsessionModalOpen = false;
			obsessionModalTrack = null;
			obsessionTriggerEl = null;
			chartDrawerCategory = null;
		}
	});

	let selectionScopeKey = $derived(
		JSON.stringify([
			data.profile.actorId,
			data.period,
			data.filters.q,
			data.filters.artist,
			data.filters.release,
			data.filters.track,
			data.filters.fromParam,
			data.filters.toParam,
			page.url.searchParams.get('max_ts') ?? '',
			page.url.searchParams.get('min_ts') ?? '',
			page.url.searchParams.get('jump') ?? '',
			page.url.searchParams.get('jump_date') ?? ''
		])
	);
	let lastSelectionScopeKey: string | null = null;
	$effect(() => {
		if (lastSelectionScopeKey !== null && lastSelectionScopeKey !== selectionScopeKey) {
			clearSelection();
		}
		lastSelectionScopeKey = selectionScopeKey;
	});
	$effect(() => {
		if (selectedIds.length > 0 && visibleSelectedIds.length === 0) {
			clearSelection();
		}
	});

	let profileBasePath = $derived(getProfileBasePath(page.url.pathname, data.profile));
	let collageImageUrl = $derived(
		`/api/v1/actors/${encodeURIComponent(data.profile.username)}/collage.png?size=${collageSize}&period=${data.period}&labels=${collageLabels ? '1' : '0'}&v=${data.stats.totalScrobbles}`
	);
	let nowPlayingApiUrl = $derived(
		`${data.publicOrigin}/api/v1/actors/${encodeURIComponent(data.profile.username)}/now-playing`
	);

	let maxTopArtistPlays = $derived(Math.max(1, data.stats.topArtists[0]?.playCount ?? 1));
	let maxTopTrackPlays = $derived(Math.max(1, data.stats.topTracks[0]?.playCount ?? 1));

	let oldestDateStr = $derived(
		data.stats.recentPagination.oldestListenAt
			? new Date(data.stats.recentPagination.oldestListenAt).toISOString().slice(0, 10)
			: undefined
	);
	let todayDateStr = $derived(new Date().toISOString().slice(0, 10));

	let activeFilterChips = $derived.by(() => {
		const chips: Array<{ label: string; value: string }> = [];
		if (data.filters.artist) {
			chips.push({ label: 'Artist', value: data.filters.artist });
		}
		if (data.filters.release) {
			chips.push({
				label: 'Album',
				value: data.filters.releaseLabel ?? 'Selected album'
			});
		}
		if (data.filters.track) {
			chips.push({
				label: 'Track',
				value: data.filters.trackLabel ?? 'Selected track'
			});
		}
		if (data.filters.from || data.filters.to) {
			const rangeText = formatDateRangeChip(data.filters.from, data.filters.to);
			if (rangeText) {
				chips.push({ label: '', value: rangeText });
			}
		}
		if (data.filters.q) {
			chips.push({ label: 'Search', value: `“${data.filters.q}”` });
		}
		return chips;
	});

	function buildRecentFilterHref(filter: {
		artist?: string;
		release?: string;
		track?: string;
		from?: string;
		to?: string;
	}): string {
		const parts: string[] = [];
		if (data.period !== '7d' || page.url.searchParams.has('period')) {
			parts.push(`period=${encodeURIComponent(data.period)}`);
		}
		if (filter.artist) parts.push(`artist=${encodeURIComponent(filter.artist)}`);
		if (filter.release) parts.push(`release=${encodeURIComponent(filter.release)}`);
		if (filter.track) parts.push(`track=${encodeURIComponent(filter.track)}`);
		if (filter.from) parts.push(`from=${encodeURIComponent(filter.from)}`);
		if (filter.to) parts.push(`to=${encodeURIComponent(filter.to)}`);
		const base = parts.length > 0 ? `${profileBasePath}?${parts.join('&')}` : profileBasePath;
		return `${base}#recent-spins`;
	}

	function buildBucketHref(bucket: ActivityBucket): string {
		return buildRecentFilterHref({ from: bucket.fromDate, to: bucket.toDate });
	}

	function buildCursorHref(params: {
		maxTs?: number | null;
		minTs?: number | null;
		jump?: 'oldest' | null;
		clearFilters?: boolean;
	}): string {
		const parts: string[] = [];
		if (data.period !== '7d' || page.url.searchParams.has('period')) {
			parts.push(`period=${encodeURIComponent(data.period)}`);
		}
		if (!params.clearFilters) {
			if (data.filters.q) parts.push(`q=${encodeURIComponent(data.filters.q)}`);
			if (data.filters.artist) parts.push(`artist=${encodeURIComponent(data.filters.artist)}`);
			if (data.filters.release) parts.push(`release=${encodeURIComponent(data.filters.release)}`);
			if (data.filters.track) parts.push(`track=${encodeURIComponent(data.filters.track)}`);
			if (data.filters.fromParam) parts.push(`from=${encodeURIComponent(data.filters.fromParam)}`);
			if (data.filters.toParam) parts.push(`to=${encodeURIComponent(data.filters.toParam)}`);
		}
		if (params.maxTs) parts.push(`max_ts=${params.maxTs}`);
		if (params.minTs) parts.push(`min_ts=${params.minTs}`);
		if (params.jump === 'oldest') parts.push('jump=oldest');
		return parts.length > 0 ? `${profileBasePath}?${parts.join('&')}` : profileBasePath;
	}

	function buildActionHref(
		actionName:
			'addScrobble' | 'addAlbumScrobbles' | 'toggleLove' | 'deleteScrobble' | 'editScrobble'
	): string {
		const parts: string[] = [];
		if (data.period !== '7d' || page.url.searchParams.has('period')) {
			parts.push(`period=${encodeURIComponent(data.period)}`);
		}
		if (data.filters.q) parts.push(`q=${encodeURIComponent(data.filters.q)}`);
		if (data.filters.artist) parts.push(`artist=${encodeURIComponent(data.filters.artist)}`);
		if (data.filters.release) parts.push(`release=${encodeURIComponent(data.filters.release)}`);
		if (data.filters.track) parts.push(`track=${encodeURIComponent(data.filters.track)}`);
		if (data.filters.fromParam) parts.push(`from=${encodeURIComponent(data.filters.fromParam)}`);
		if (data.filters.toParam) parts.push(`to=${encodeURIComponent(data.filters.toParam)}`);
		const maxTs = page.url.searchParams.get('max_ts');
		const minTs = page.url.searchParams.get('min_ts');
		const jumpDate = page.url.searchParams.get('jump_date');
		const jump = page.url.searchParams.get('jump');
		if (maxTs) parts.push(`max_ts=${encodeURIComponent(maxTs)}`);
		else if (jumpDate) parts.push(`jump_date=${encodeURIComponent(jumpDate)}`);
		if (minTs) parts.push(`min_ts=${encodeURIComponent(minTs)}`);
		if (jump === 'oldest') parts.push('jump=oldest');
		return parts.length > 0 ? `?/${actionName}&${parts.join('&')}` : `?/${actionName}`;
	}

	function handleJumpDateSubmit(e: SubmitEvent) {
		e.preventDefault();
		const formEl = e.currentTarget as HTMLFormElement;
		const formData = new FormData(formEl);
		const raw = formData.get('jump_date');
		const val = typeof raw === 'string' ? raw.trim() : '';
		const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(val);
		if (!match) return;
		const year = Number.parseInt(match[1], 10);
		const month = Number.parseInt(match[2], 10);
		const day = Number.parseInt(match[3], 10);
		const nextDaySec = Math.floor(Date.UTC(year, month - 1, day + 1, 0, 0, 0, 0) / 1000);
		if (!Number.isSafeInteger(nextDaySec) || nextDaySec <= 0) return;
		// eslint-disable-next-line svelte/no-navigation-without-resolve
		void goto(buildCursorHref({ maxTs: nextDaySec }));
	}

	const MONTH_NAMES = [
		'Jan',
		'Feb',
		'Mar',
		'Apr',
		'May',
		'Jun',
		'Jul',
		'Aug',
		'Sep',
		'Oct',
		'Nov',
		'Dec'
	] as const;

	function formatCalendarMonthLabel(entry: { year: number; month: number; count: number }): string {
		const name = MONTH_NAMES[entry.month - 1] ?? String(entry.month);
		return `${name} ${entry.year} (${entry.count.toLocaleString()})`;
	}

	function handleJumpMonthChange(e: Event) {
		const selectEl = e.currentTarget as HTMLSelectElement;
		const val = selectEl.value.trim();
		const match = /^(\d{4})-(\d{2})$/.exec(val);
		if (!match) return;
		const year = Number.parseInt(match[1], 10);
		const month = Number.parseInt(match[2], 10);
		const nextMonthSec = Math.floor(Date.UTC(year, month, 1, 0, 0, 0, 0) / 1000);
		if (!Number.isSafeInteger(nextMonthSec) || nextMonthSec <= 0) return;
		// eslint-disable-next-line svelte/no-navigation-without-resolve
		void goto(buildCursorHref({ maxTs: nextMonthSec }));
	}

	function formatTimeAgo(dateVal: Date | string): string {
		const date = typeof dateVal === 'string' ? new Date(dateVal) : dateVal;
		const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
		if (diffSec < 60) return 'just now';
		if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
		if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
		if (diffSec < 30 * 86400) return `${Math.floor(diffSec / 86400)}d ago`;
		return date.toLocaleDateString();
	}

	async function toggleFeaturedEditor() {
		if (showPinFeatured) {
			await closeFeaturedEditor();
			return;
		}
		const visibleFeatured = showFeaturedPin ? data.featuredResolved : null;
		featType = visibleFeatured?.type ?? 'album';
		featNote = visibleFeatured?.resolvedNote ?? visibleFeatured?.note ?? '';
		if (visibleFeatured && (visibleFeatured.source === 'custom' || !visibleFeatured.isLinkable)) {
			featCustomMode = true;
			featSelected = null;
			featSearchQuery = '';
			featTitle = visibleFeatured.title;
			featArtist =
				visibleFeatured.type === 'artist'
					? ''
					: (visibleFeatured.resolvedArtist ?? visibleFeatured.artist ?? '');
		} else if (visibleFeatured) {
			featCustomMode = false;
			const resolvedArtist =
				visibleFeatured.type === 'artist'
					? undefined
					: (visibleFeatured.resolvedArtist ?? visibleFeatured.artist);
			featSelected = {
				type: visibleFeatured.type,
				title: visibleFeatured.title,
				artist: resolvedArtist,
				album: visibleFeatured.album,
				releaseId: visibleFeatured.releaseId,
				coverUrl: visibleFeatured.resolvedCoverUrl ?? visibleFeatured.coverUrl ?? null
			};
			featSearchQuery =
				resolvedArtist && visibleFeatured.type !== 'artist'
					? `${visibleFeatured.title} — ${resolvedArtist}`
					: visibleFeatured.title;
			featTitle = '';
			featArtist = '';
		} else {
			featCustomMode = false;
			featSelected = null;
			featSearchQuery = '';
			featTitle = '';
			featArtist = '';
		}
		featError = null;
		showPinFeatured = true;
		await tick();
		if (showPinFeatured && featTypeEl?.isConnected) {
			featTypeEl.focus();
		}
	}

	function handleFeaturedTypeChange(nextType: 'album' | 'track' | 'artist') {
		featType = nextType;
		if (featSelected && featSelected.type !== nextType) {
			featSelected = null;
			featSearchQuery = '';
		}
		if (nextType === 'artist') {
			featArtist = '';
		}
	}

	function enterFeaturedCustomMode(prefillQuery: string) {
		featCustomMode = true;
		featSelected = null;
		featTitle = prefillQuery;
		featArtist = '';
	}

	function exitFeaturedCustomMode() {
		featCustomMode = false;
		featTitle = '';
		featArtist = '';
	}

	async function closeFeaturedEditor() {
		showPinFeatured = false;
		await tick();
		if (featuredTriggerEl?.isConnected) {
			featuredTriggerEl.focus();
		}
	}

	async function saveFeatured(clear = false) {
		if (featAction !== null) return;
		if (!clear && !canSaveFeatured) return;
		featAction = clear ? 'clear' : 'save';
		featError = null;
		let saved = false;
		try {
			const featuredPayload = clear
				? null
				: featCustomMode
					? {
							type: featType,
							title: featTitle.trim(),
							artist: featType === 'artist' ? undefined : featArtist.trim() || undefined,
							note: featNote.trim() || undefined,
							source: 'custom' as const
						}
					: {
							type: featSelected!.type,
							title: featSelected!.title,
							artist: featSelected!.type === 'artist' ? undefined : featSelected!.artist,
							album: featSelected!.album,
							note: featNote.trim() || undefined,
							releaseId: featSelected!.releaseId,
							coverUrl: featSelected!.coverUrl ?? undefined,
							source: 'catalog' as const
						};

			const res = await fetch('/api/settings/featured', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ featured: featuredPayload })
			});
			if (!res.ok) {
				const msg = `Could not save featured pick (${res.status}).`;
				featError = msg;
				announceAssertive(msg);
				return;
			}
			showPinFeatured = false;
			saved = true;
			announcePolite(
				clear
					? 'Cleared featured pick.'
					: `Saved featured ${featuredPayload?.type}: ${featuredPayload?.title}.`
			);
			await invalidateAll();
		} catch (err) {
			const msg = err instanceof Error ? err.message : 'Network error';
			featError = msg;
			announceAssertive(msg);
		} finally {
			featAction = null;
		}

		if (saved) {
			await tick();
			if (featuredTriggerEl?.isConnected) {
				featuredTriggerEl.focus();
			}
		}
	}

	async function shareSpin(opts: { scrobbleId?: string; useNowPlaying?: boolean; key: string }) {
		sharingKey = opts.key;
		shareStatus = null;
		try {
			const res = await fetch('/api/share-spin', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					scrobbleId: opts.scrobbleId,
					useNowPlaying: opts.useNowPlaying,
					postToMastodon: alsoPostMastodon,
					...(alsoPostMastodon ? { mastodonMode: spinMastodonMode } : {})
				})
			});
			if (!res.ok) {
				shareStatus = { text: `Share failed (${res.status})`, isError: true };
				return;
			}
			const body = (await res.json().catch(() => ({}))) as {
				mastodonUrl?: string | null;
				mastodonWarning?: string | null;
			};
			shareStatus = {
				text: body.mastodonUrl
					? spinMastodonMode === 'boost'
						? `Shared spin to Fediverse and boosted it on ${data.profile.instanceDomain}.`
						: `Shared spin to Fediverse and posted natively to ${data.profile.instanceDomain}.`
					: body.mastodonWarning
						? `Shared spin to Fediverse. ${body.mastodonWarning}`
						: 'Shared spin with your followers.',
				isError: false
			};
		} catch (err) {
			shareStatus = { text: err instanceof Error ? err.message : 'Share error', isError: true };
		} finally {
			sharingKey = null;
		}
	}

	function enterRotationCustomMode(prefillQuery: string) {
		rotCustomMode = true;
		rotSelected = null;
		rotAlbum = prefillQuery;
		rotArtist = '';
	}

	function exitRotationCustomMode() {
		rotCustomMode = false;
		rotArtist = '';
		rotAlbum = '';
	}

	async function addToRotation(e: SubmitEvent) {
		e.preventDefault();
		const isCustom = rotCustomMode;
		const artistName = isCustom ? rotArtist.trim() : (rotSelected?.artist?.trim() ?? '');
		const albumName = isCustom ? rotAlbum.trim() : (rotSelected?.title.trim() ?? '');
		if (!artistName || !albumName) return;
		rotSaving = true;
		rotMsg = null;
		try {
			const res = await fetch('/api/rotation', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					artistName,
					albumName,
					note: rotNote.trim(),
					releaseId: isCustom ? null : (rotSelected?.releaseId ?? null),
					coverUrl: isCustom ? null : (rotSelected?.coverUrl ?? null),
					source: isCustom ? 'custom' : 'catalog'
				})
			});
			const body = (await res.json().catch(() => ({}))) as { message?: string };
			if (!res.ok) {
				const msg = body.message || `Add failed (${res.status})`;
				rotMsg = { text: msg, isError: true };
				announceAssertive(msg);
				return;
			}
			rotSelected = null;
			rotSearchQuery = '';
			rotCustomMode = false;
			rotArtist = '';
			rotAlbum = '';
			rotNote = '';
			const msg = `Added ${albumName} by ${artistName} to rotation.`;
			rotMsg = { text: msg, isError: false };
			announcePolite(msg);
			await invalidateAll();
		} catch (err) {
			const msg = err instanceof Error ? err.message : 'Network error';
			rotMsg = { text: msg, isError: true };
			announceAssertive(msg);
		} finally {
			rotSaving = false;
		}
	}

	async function toggleFollow() {
		const currentFollow = data.viewerFollow;
		if (!currentFollow || followBusy) return;

		followBusy = true;
		followError = null;
		const displayName = data.profile.displayName || data.profile.username;

		try {
			if (currentFollow.state === null) {
				const res = await fetch('/api/follows', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ target: data.profile.handle })
				});
				const body = (await res.json().catch(() => ({}))) as {
					state?: string;
					message?: string;
				};
				if (!res.ok) {
					const msg = body.message || `Follow failed (${res.status})`;
					followError = msg;
					announceAssertive(msg);
					return;
				}
				announcePolite(
					body.state === 'pending'
						? `Requested to follow ${displayName}.`
						: `Following ${displayName}.`
				);
				await invalidateAll();
			} else if (currentFollow.followId) {
				const res = await fetch('/api/follows', {
					method: 'DELETE',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ followId: currentFollow.followId })
				});
				const body = (await res.json().catch(() => ({}))) as { message?: string };
				if (!res.ok) {
					const msg = body.message || `Unfollow failed (${res.status})`;
					followError = msg;
					announceAssertive(msg);
					return;
				}
				announcePolite(
					currentFollow.state === 'pending'
						? `Canceled follow request for ${displayName}.`
						: `Unfollowed ${displayName}.`
				);
				await invalidateAll();
			}
		} catch (err) {
			const msg = err instanceof Error ? err.message : 'Network error';
			followError = msg;
			announceAssertive(msg);
		} finally {
			followBusy = false;
		}
	}

	async function removeFromRotation(id: string) {
		if (removingRotationId === id) return;
		removingRotationId = id;
		rotMsg = null;
		const deletedIndex = data.rotation.findIndex((entry) => entry.id === id);
		const item = deletedIndex >= 0 ? data.rotation[deletedIndex] : undefined;
		let removed = false;
		try {
			const res = await fetch('/api/rotation', {
				method: 'DELETE',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ id })
			});
			if (!res.ok) {
				const msg = `Remove failed (${res.status})`;
				rotMsg = { text: msg, isError: true };
				announceAssertive(msg);
				return;
			}
			const msg = item
				? `Removed ${item.albumName} by ${item.artistName} from rotation.`
				: 'Removed album from rotation.';
			rotMsg = { text: msg, isError: false };
			announcePolite(msg);
			removed = true;
			await invalidateAll();
		} catch (err) {
			const msg = err instanceof Error ? err.message : 'Network error';
			rotMsg = { text: msg, isError: true };
			announceAssertive(msg);
		} finally {
			if (removingRotationId === id) {
				removingRotationId = null;
			}
		}

		if (removed) {
			await focusAfterRemoval({
				remainingIds: data.rotation.map((entry) => entry.id),
				deletedIndex,
				registry: rotationRemoveEls,
				fallback: rotationHeadingEl
			});
		}
	}
</script>

<svelte:head>
	<title>{data.profile.displayName || data.profile.username} · FediScrobble</title>
	<meta
		name="description"
		content={`${data.profile.displayName || data.profile.username} (${data.profile.handle}) has ${data.stats.totalScrobbles.toLocaleString()} scrobbles on FediScrobble.`}
	/>
	<link
		rel="canonical"
		href={`${data.publicOrigin}/users/${encodeURIComponent(data.profile.username)}`}
	/>
	<link rel="alternate" type="application/activity+json" href={data.profile.uri} />
	<link rel="me" href={data.profile.mastodonActorUri} />
	<meta property="og:type" content="profile" />
	<meta
		property="og:title"
		content={`${data.profile.displayName} (${data.profile.handle}) · FediScrobble`}
	/>
	<meta
		property="og:description"
		content={`${data.stats.totalScrobbles} scrobbles on FediScrobble, federated across ActivityPub.`}
	/>
	<meta
		property="og:url"
		content={`${data.publicOrigin}/users/${encodeURIComponent(data.profile.username)}`}
	/>
	<meta
		property="og:image"
		content={`${data.publicOrigin}/api/v1/actors/${encodeURIComponent(data.profile.username)}/collage.png?size=3&period=7d`}
	/>
	<meta name="twitter:card" content="summary_large_image" />
</svelte:head>

<main class="mx-auto max-w-6xl px-4 pt-4 pb-12 sm:px-6">
	<StatusBanner
		message={shareStatus?.text}
		tone={shareStatus?.isError ? 'error' : 'success'}
		variant="box"
		class="mb-5 !py-3"
	/>

	<!-- Listener Profile Header -->
	<section class="fs-panel-warm p-6 sm:p-8">
		{#if data.profile.movedToUri && /^https?:\/\//i.test(data.profile.movedToUri)}
			<div class="fs-meta mb-5 border-b border-[var(--fs-line)] pb-4 text-[var(--fs-gold)]">
				This listener moved their account to
				<a href={data.profile.movedToUri} rel="external noopener noreferrer" class="fs-link">
					{data.profile.movedToUri}
				</a>.
			</div>
		{/if}

		<div class="flex flex-wrap items-start justify-between gap-6">
			<div class="flex items-start gap-4 sm:gap-5">
				{#if data.profile.avatarUrl}
					<img
						src={data.profile.avatarUrl}
						alt=""
						class="h-16 w-16 shrink-0 rounded-full object-cover ring-2 ring-[var(--fs-accent)]/40 sm:h-20 sm:w-20"
					/>
				{:else}
					<div
						aria-hidden="true"
						class="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-[var(--fs-accent)]/20 text-2xl font-bold text-[var(--fs-accent)] sm:h-20 sm:w-20"
					>
						{data.profile.username.slice(0, 1).toUpperCase()}
					</div>
				{/if}

				<div class="min-w-0">
					<h1 class="fs-display">{data.profile.displayName || data.profile.username}</h1>
					<p class="fs-body mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
						<span class="font-medium text-[var(--fs-accent)]">{data.profile.handle}</span>
						{#if /^https?:\/\//i.test(data.profile.mastodonActorUri)}
							<!-- eslint-disable svelte/no-navigation-without-resolve -->
							<a
								href={data.profile.mastodonActorUri}
								target="_blank"
								rel="me noopener noreferrer"
								class="fs-meta fs-link"
							>
								Fediverse profile on {data.profile.instanceDomain}
							</a>
							<!-- eslint-enable svelte/no-navigation-without-resolve -->
						{/if}
					</p>
					{#if data.profile.summary}
						<p class="fs-meta mt-2 max-w-[62ch] text-[var(--fs-muted)]">{data.profile.summary}</p>
					{/if}
				</div>
			</div>

			<div class="flex flex-col items-start sm:items-end">
				<p class="fs-tabular text-3xl font-bold tracking-tight text-[var(--fs-ink)]">
					{data.stats.totalScrobbles.toLocaleString()}
				</p>
				<p class="fs-meta text-[var(--fs-muted)]">total spins</p>
				{#if data.isOwner}
					<div class="mt-3 flex flex-wrap items-center justify-start gap-2 sm:justify-end">
						<button
							bind:this={featuredTriggerEl}
							type="button"
							aria-expanded={showPinFeatured}
							aria-controls="featured-pick-panel"
							onclick={() => void toggleFeaturedEditor()}
							class="fs-btn-ghost !px-2.5 !py-1 !text-xs"
						>
							{showFeaturedPin && data.featured ? 'Edit featured pick' : 'Pin featured pick'}
						</button>
						<a href={resolve('/settings')} class="fs-btn-ghost !px-2.5 !py-1 !text-xs">
							Account settings
						</a>
					</div>
				{:else if data.viewerFollow}
					{@const followState = data.viewerFollow.state}
					{@const profileLabel = data.profile.displayName || data.profile.username}
					<div class="mt-3 flex flex-col items-start gap-1.5 sm:items-end">
						<ToggleButton
							label="Follow"
							contextLabel={profileLabel}
							pressed={followState === 'accepted'
								? true
								: followState === 'pending'
									? 'mixed'
									: false}
							disabled={followBusy}
							busy={followBusy}
							aria-describedby={followState === 'pending' ? 'follow-status-note' : undefined}
							title={followState === 'accepted'
								? 'Click to unfollow'
								: followState === 'pending'
									? 'Click to cancel follow request'
									: undefined}
							onclick={toggleFollow}
							class={followState === null
								? 'fs-btn-primary !px-3.5 !py-1.5 !text-xs'
								: 'fs-btn-ghost !px-3.5 !py-1.5 !text-xs'}
						/>
						{#if followState === 'pending'}
							<p id="follow-status-note" class="fs-meta text-[var(--fs-muted)]">
								Follow request pending
							</p>
						{:else if followState === 'accepted'}
							<p class="fs-meta text-[var(--fs-accent)]">Following</p>
						{/if}
						{#if followError}
							<p role="alert" class="fs-meta text-[var(--fs-danger)]">{followError}</p>
						{/if}
					</div>
				{/if}
			</div>
		</div>

		{#if showFeaturedPin && data.featuredResolved}
			<div
				class="mt-5 flex items-center gap-3.5 rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-tint)] p-3.5"
			>
				<AlbumArt
					src={data.featuredResolved.resolvedCoverUrl ?? null}
					alt=""
					seed={`${data.featuredResolved.resolvedArtist ?? data.featuredResolved.title}:${data.featuredResolved.title}`}
					sizeClass="h-12 w-12"
					roundedClass="rounded-lg"
				/>
				<div class="min-w-0 flex-1">
					<!-- eslint-disable svelte/no-navigation-without-resolve -->
					<div class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
						<span class="text-[11px] font-semibold tracking-wider text-[var(--fs-muted)] uppercase">
							Pinned {data.featuredResolved.type}:
						</span>
						{#if data.featuredResolved.entityHref}
							<a
								href={data.featuredResolved.entityHref}
								class="fs-body fs-link truncate font-semibold"
							>
								{data.featuredResolved.title}
							</a>
						{:else}
							<strong class="fs-body truncate font-semibold text-[var(--fs-ink)]">
								{data.featuredResolved.title}
							</strong>
						{/if}
						{#if data.featuredResolved.resolvedArtist && data.featuredResolved.type !== 'artist'}
							<span class="fs-meta text-[var(--fs-muted)]">by</span>
							{#if data.featuredResolved.artistHref}
								<a href={data.featuredResolved.artistHref} class="fs-meta fs-link truncate">
									{data.featuredResolved.resolvedArtist}
								</a>
							{:else}
								<span class="fs-meta truncate text-[var(--fs-muted)]">
									{data.featuredResolved.resolvedArtist}
								</span>
							{/if}
						{/if}
						{#if !data.featuredResolved.isLinkable && data.featuredResolved.source === 'custom'}
							<span
								class="rounded border border-[var(--fs-line)] bg-[var(--fs-surface)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--fs-muted)]"
							>
								Unlinked entry
							</span>
						{/if}
					</div>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
					{#if data.featuredResolved.resolvedNote}
						<p class="fs-meta mt-0.5 truncate text-[var(--fs-muted)]">
							{data.featuredResolved.resolvedNote}
						</p>
					{/if}
				</div>
			</div>
		{/if}

		{#if showPinFeatured && data.isOwner}
			<div
				id="featured-pick-panel"
				class="mt-5 rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-tint)] p-4 sm:p-5"
			>
				<div class="grid items-start gap-4 sm:grid-cols-12">
					<FormField id="feat-type" label="Type" class="sm:col-span-2">
						<select
							id="feat-type"
							bind:this={featTypeEl}
							value={featType}
							onchange={(e) =>
								handleFeaturedTypeChange(e.currentTarget.value as 'album' | 'track' | 'artist')}
							class="fs-input w-full"
						>
							<option value="album">Album</option>
							<option value="track">Track</option>
							<option value="artist">Artist</option>
						</select>
					</FormField>

					{#if !featCustomMode}
						<div class="sm:col-span-6">
							<LibraryEntityPicker
								id="feat-search"
								entityType={featType}
								label="Search"
								defaultScope="me"
								selected={featSelected}
								bind:query={featSearchQuery}
								disabled={featSaving}
								onselect={(entity: CatalogEntitySelection) => {
									featSelected = entity;
									featError = null;
								}}
								onclear={() => {
									featSelected = null;
								}}
								onusecustom={enterFeaturedCustomMode}
							/>
						</div>
					{:else}
						<div class="space-y-3 sm:col-span-6">
							<div
								class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--fs-line)] bg-[var(--fs-surface)] px-3 py-2"
							>
								<p class="fs-meta text-[var(--fs-muted)]">
									Custom entry — displays as plain text without a catalog link.
								</p>
								<button
									type="button"
									onclick={exitFeaturedCustomMode}
									class="fs-link fs-meta shrink-0"
								>
									Search library instead
								</button>
							</div>
							<div class="grid gap-3 {featType === 'artist' ? '' : 'sm:grid-cols-2'}">
								<FormField
									id="feat-title"
									label={featType === 'album'
										? 'Album title'
										: featType === 'track'
											? 'Track title'
											: 'Artist name'}
								>
									<input
										id="feat-title"
										type="text"
										bind:value={featTitle}
										placeholder={featType === 'album'
											? 'e.g. Even In Arcadia'
											: featType === 'track'
												? 'e.g. Emergence'
												: 'e.g. Sleep Token'}
										class="fs-input w-full"
									/>
								</FormField>
								{#if featType !== 'artist'}
									<FormField id="feat-artist" label="Artist (optional)">
										<input
											id="feat-artist"
											type="text"
											bind:value={featArtist}
											placeholder="e.g. Sleep Token"
											class="fs-input w-full"
										/>
									</FormField>
								{/if}
							</div>
						</div>
					{/if}

					<FormField id="feat-note" label="Note (optional)" class="sm:col-span-4">
						<input
							id="feat-note"
							type="text"
							bind:value={featNote}
							maxlength="200"
							placeholder="Add a short liner note…"
							class="fs-input w-full"
						/>
					</FormField>
				</div>
				{#if featError}
					<p role="alert" class="fs-meta mt-2.5 text-[var(--fs-danger)]">{featError}</p>
				{/if}
				<div class="mt-4 flex flex-wrap gap-2.5">
					<ActionButton
						type="button"
						pending={featAction === 'save'}
						pendingLabel="Saving…"
						disabled={featSaving || !canSaveFeatured}
						onclick={() => saveFeatured(false)}
						class="fs-btn-primary"
					>
						Save featured pick
					</ActionButton>
					{#if showFeaturedPin && data.featured}
						<ActionButton
							type="button"
							pending={featAction === 'clear'}
							pendingLabel="Clearing…"
							disabled={featSaving}
							onclick={() => saveFeatured(true)}
							class="fs-btn-ghost text-[var(--fs-danger)]"
						>
							Clear pick
						</ActionButton>
					{/if}
					<button type="button" onclick={() => void closeFeaturedEditor()} class="fs-btn-ghost">
						Cancel
					</button>
				</div>
			</div>
		{/if}

		{#if data.stats.nowPlaying}
			<div
				class="mt-6 flex flex-wrap items-center justify-between gap-4 border-t border-[var(--fs-line)] pt-5"
			>
				<div class="flex min-w-0 items-center gap-4">
					<AlbumArt
						src={data.stats.nowPlaying.coverUrl}
						alt=""
						seed={`${data.stats.nowPlaying.artistName}:${data.stats.nowPlaying.albumName || data.stats.nowPlaying.trackName}`}
						sizeClass="h-14 w-14"
						spinning={true}
						priority={true}
						width={56}
						height={56}
					/>
					<div class="min-w-0">
						<div class="fs-meta flex items-center gap-2 font-semibold text-[var(--fs-warm)]">
							<span class="inline-flex items-end gap-0.5" aria-hidden="true">
								<span class="fs-eq-bar"></span>
								<span class="fs-eq-bar"></span>
								<span class="fs-eq-bar"></span>
							</span>
							<span>Spinning right now</span>
						</div>
						<!-- eslint-disable svelte/no-navigation-without-resolve -->
						<p class="fs-body mt-0.5 font-semibold [overflow-wrap:anywhere] text-[var(--fs-ink)]">
							<a
								href={trackHref(data.stats.nowPlaying.artistName, data.stats.nowPlaying.trackName)}
								class="fs-link text-[var(--fs-ink)]"
							>
								{data.stats.nowPlaying.trackName}
							</a>
						</p>
						<p class="fs-meta [overflow-wrap:anywhere] text-[var(--fs-muted)]">
							<a href={artistHref(data.stats.nowPlaying.artistName)} class="fs-link-muted">
								{data.stats.nowPlaying.artistName}
							</a>
							{#if data.stats.nowPlaying.albumName}
								<span aria-hidden="true"> · </span>
								<a
									href={albumHref(
										data.stats.nowPlaying.artistName,
										data.stats.nowPlaying.albumName
									)}
									class="fs-link-muted"
								>
									{data.stats.nowPlaying.albumName}
								</a>
							{/if}
						</p>
						<!-- eslint-enable svelte/no-navigation-without-resolve -->
					</div>
				</div>

				{#if data.isOwner}
					<div class="flex flex-col items-end gap-2">
						<div class="flex flex-wrap items-center gap-3">
							<label class="fs-meta flex items-center gap-2 text-[var(--fs-muted)]">
								<input
									type="checkbox"
									bind:checked={alsoPostMastodon}
									class="accent-[var(--fs-accent)]"
								/>
								Also post to {data.profile.instanceDomain}
							</label>
							<ActionButton
								type="button"
								pending={sharingKey === 'now'}
								pendingLabel="Sharing…"
								onclick={() => shareSpin({ useNowPlaying: true, key: 'now' })}
								class="fs-btn-primary shrink-0"
							>
								Share spin
							</ActionButton>
						</div>
						{#if alsoPostMastodon}
							<fieldset
								class="fs-meta max-w-md space-y-1.5 rounded-[var(--fs-radius-md)] border border-[var(--fs-line)] bg-[var(--fs-surface-raised)] p-3 text-[var(--fs-muted)]"
							>
								<legend class="px-1 font-medium text-[var(--fs-ink)]">Cross-post mode</legend>
								<label class="flex cursor-pointer items-start gap-2">
									<input
										type="radio"
										name="now-playing-mastodon-mode"
										value="boost"
										bind:group={spinMastodonMode}
										class="mt-0.5 accent-[var(--fs-accent)]"
									/>
									<span>
										<span class="font-medium text-[var(--fs-ink)]">Boost FediScrobble post</span>
										— Boosts your FediScrobble post on Mastodon so followers of both accounts only see
										it once.
									</span>
								</label>
								<label class="flex cursor-pointer items-start gap-2">
									<input
										type="radio"
										name="now-playing-mastodon-mode"
										value="native"
										bind:group={spinMastodonMode}
										class="mt-0.5 accent-[var(--fs-accent)]"
									/>
									<span>
										<span class="font-medium text-[var(--fs-ink)]">Post natively to Mastodon</span>
										— Publishes a separate native post from your Mastodon account with cover art attached.
									</span>
								</label>
							</fieldset>
						{/if}
					</div>
				{/if}
			</div>
		{/if}

		{#if data.tasteWithViewer && data.viewerUsername}
			<div
				class="fs-meta mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--fs-line)] pt-4"
			>
				<p class="text-[var(--fs-muted)]">
					<strong class="fs-tabular font-semibold text-[var(--fs-accent)]">
						{data.tasteWithViewer.score}% taste match
					</strong>
					<span> ({data.tasteWithViewer.label})</span>
					{#if data.tasteWithViewer.sharedArtists.length > 0}
						<span>
							· Shared favorites: {data.tasteWithViewer.sharedArtists
								.slice(0, 3)
								.map((a) => a.artistName)
								.join(', ')}
						</span>
					{/if}
				</p>
				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				<a
					href={`/compare?a=${encodeURIComponent(data.viewerUsername)}&b=${encodeURIComponent(data.profile.username)}`}
					class="fs-link font-semibold"
				>
					Compare full crates
				</a>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			</div>
		{/if}

		<ProfileSectionTabs basePath={profileBasePath} activeSection="profile" class="mt-6" />

		<dl class="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-4">
			<div>
				<dt class="fs-meta text-[var(--fs-muted)]">Current streak</dt>
				<dd class="fs-h2 fs-tabular mt-0.5 text-[var(--fs-accent)]">
					{data.milestones.currentStreakDays}
					{data.milestones.currentStreakDays === 1 ? 'day' : 'days'}
				</dd>
			</div>
			<div>
				<dt class="fs-meta text-[var(--fs-muted)]">Longest streak</dt>
				<dd class="fs-h2 fs-tabular mt-0.5 text-[var(--fs-ink)]">
					{data.milestones.longestStreakDays}
					{data.milestones.longestStreakDays === 1 ? 'day' : 'days'}
				</dd>
			</div>
			<div>
				<dt class="fs-meta text-[var(--fs-muted)]">Unique artists</dt>
				<dd class="fs-h2 fs-tabular mt-0.5 text-[var(--fs-ink)]">
					{data.milestones.uniqueArtists.toLocaleString()}
				</dd>
			</div>
			<div>
				<dt class="fs-meta text-[var(--fs-muted)]">Active days</dt>
				<dd class="fs-h2 fs-tabular mt-0.5 text-[var(--fs-ink)]">
					{data.milestones.activeDaysTotal.toLocaleString()}
				</dd>
			</div>
		</dl>

		{#if data.milestones.badges.length > 0}
			<div class="mt-5 border-t border-[var(--fs-line)] pt-4">
				<p class="fs-meta mb-2.5 text-[var(--fs-muted)]">Milestones reached</p>
				<ul class="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
					{#each data.milestones.badges as badge (badge.id)}
						<li
							class="rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)]/60 px-3.5 py-2.5"
						>
							<p class="fs-body font-semibold text-[var(--fs-ink)]">{badge.title}</p>
							<p class="fs-meta mt-0.5 text-[var(--fs-muted)]">{badge.detail}</p>
						</li>
					{/each}
				</ul>
			</div>
		{/if}
	</section>

	{#if displayedActiveObsession}
		<div class="mt-6">
			<ObsessionCard
				obsession={displayedActiveObsession}
				isOwner={data.isOwner}
				historyHref={`${profileBasePath}/obsessions`}
				onedit={data.isOwner
					? (trigger: HTMLButtonElement | null) => {
							if (!displayedActiveObsession) return;
							openObsessionModal(
								{
									artist: displayedActiveObsession.artist,
									track: displayedActiveObsession.track,
									album: displayedActiveObsession.album || null,
									recordingMbid: displayedActiveObsession.recording_mbid,
									coverUrl: displayedActiveObsession.cover_url ?? null
								},
								trigger
							);
						}
					: undefined}
				onended={handleObsessionEnded}
			/>
		</div>
	{/if}

	{#if obsessionStatus}
		<div
			role="status"
			class="fs-meta mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--fs-accent)]/40 bg-[var(--fs-surface)] px-4 py-2.5 text-[var(--fs-accent)]"
		>
			<span>{obsessionStatus}</span>
			{#if !displayedActiveObsession}
				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				<a href={`${profileBasePath}/obsessions`} class="fs-link font-semibold">View history</a>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			{/if}
		</div>
	{/if}

	<!-- Listening Charts -->
	<section class="mt-12">
		<div class="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--fs-line)]">
			<h2 class="fs-h2 pb-3">Listening charts</h2>
			<!-- eslint-disable svelte/no-navigation-without-resolve -->
			<nav aria-label="Chart time period" class="flex flex-wrap items-center gap-1">
				{#each STATS_PERIODS as p (p.value)}
					<a
						href={`${profileBasePath}?period=${p.value}`}
						aria-current={data.period === p.value ? 'page' : undefined}
						class="fs-tab"
					>
						{p.label}
					</a>
				{/each}
			</nav>
			<!-- eslint-enable svelte/no-navigation-without-resolve -->
		</div>

		<ListeningActivityChart
			activity={data.stats.listeningActivity}
			activeFrom={data.filters.from}
			activeTo={data.filters.to}
			{buildBucketHref}
		/>

		<div class="mt-6 grid grid-cols-1 gap-10 lg:grid-cols-12">
			<div class="min-w-0 lg:col-span-7">
				<div class="mb-4 flex items-baseline justify-between gap-3">
					<h3 class="fs-body font-semibold text-[var(--fs-ink)]">Top albums</h3>
					{#if data.stats.chartTotals.albums > data.stats.topAlbums.length}
						<button
							type="button"
							onclick={(e) => openChartDrawer('albums', e.currentTarget)}
							aria-label={`View all ${data.stats.chartTotals.albums.toLocaleString()} top albums`}
							class="fs-meta fs-link fs-tabular shrink-0 cursor-pointer"
						>
							View all ({data.stats.chartTotals.albums.toLocaleString()})
						</button>
					{/if}
				</div>
				{#if data.stats.topAlbums.length === 0}
					<div class="fs-panel fs-body p-6 text-[var(--fs-muted)]">
						No album spins recorded in this period yet.
					</div>
				{:else}
					<div class="grid grid-cols-2 gap-4 sm:grid-cols-3">
						{#each data.stats.topAlbums as album (album.releaseId)}
							{@const isSelected = data.filters.release === album.releaseId}
							<div
								class={`group flex min-w-0 flex-col rounded-xl transition-colors ${
									isSelected
										? 'ring-2 ring-[var(--fs-accent)] ring-offset-2 ring-offset-[var(--fs-bg)]'
										: ''
								}`}
							>
								<!-- eslint-disable svelte/no-navigation-without-resolve -->
								<a
									href={albumHref(album.artistName, album.albumName)}
									class="flex min-w-0 flex-col"
								>
									<AlbumArt
										src={album.coverUrl}
										alt=""
										seed={`${album.artistName}:${album.albumName}`}
										sizeClass="aspect-square w-full"
										roundedClass="rounded-xl"
									/>
									<span
										class="fs-body fs-link mt-2.5 truncate font-semibold text-[var(--fs-ink)] transition-colors group-hover:text-[var(--fs-accent)]"
									>
										{album.albumName}
									</span>
								</a>
								<div
									class="fs-meta flex items-baseline justify-between gap-2 text-[var(--fs-muted)]"
								>
									<a href={artistHref(album.artistName)} class="fs-link-muted truncate">
										{album.artistName}
									</a>
									<span class="fs-tabular shrink-0">
										<a
											href={buildRecentFilterHref({ release: album.releaseId })}
											aria-current={isSelected ? 'true' : undefined}
											aria-label={`Filter recent spins by ${album.albumName} (${album.playCount} ${album.playCount === 1 ? 'spin' : 'spins'})`}
											class="fs-link-muted"
										>
											{album.playCount}
											{album.playCount === 1 ? 'spin' : 'spins'}
										</a>
									</span>
								</div>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
							</div>
						{/each}
					</div>
				{/if}
			</div>

			<div class="min-w-0 lg:col-span-5">
				<div class="mb-4 flex items-baseline justify-between gap-3">
					<h3 class="fs-body font-semibold text-[var(--fs-ink)]">Top artists</h3>
					{#if data.stats.chartTotals.artists > data.stats.topArtists.length}
						<button
							type="button"
							onclick={(e) => openChartDrawer('artists', e.currentTarget)}
							aria-label={`View all ${data.stats.chartTotals.artists.toLocaleString()} top artists`}
							class="fs-meta fs-link fs-tabular shrink-0 cursor-pointer"
						>
							View all ({data.stats.chartTotals.artists.toLocaleString()})
						</button>
					{/if}
				</div>
				{#if data.stats.topArtists.length === 0}
					<div class="fs-panel fs-body p-6 text-[var(--fs-muted)]">No artist spins yet.</div>
				{:else}
					<ol class="fs-panel divide-y divide-[var(--fs-line)] p-4">
						{#each data.stats.topArtists as artist, i (artist.artistName)}
							{@const pct = Math.max(8, Math.round((artist.playCount / maxTopArtistPlays) * 100))}
							{@const isSelected =
								data.filters.artist.toLowerCase() === artist.artistName.toLowerCase()}
							<li
								class={`-mx-2 rounded-lg px-2 py-2.5 first:pt-1 last:pb-1 ${
									isSelected ? 'bg-[var(--fs-surface-raised)]' : ''
								}`}
							>
								<!-- eslint-disable svelte/no-navigation-without-resolve -->
								<div class="fs-body flex items-center justify-between gap-3">
									<span class="flex min-w-0 items-baseline font-medium text-[var(--fs-ink)]">
										<span
											class="fs-tabular mr-2.5 inline-block w-5 shrink-0 text-[var(--fs-muted)]"
										>
											{i + 1}.
										</span>
										<a
											href={artistHref(artist.artistName)}
											class="fs-link truncate text-[var(--fs-ink)]"
										>
											{artist.artistName}
										</a>
									</span>
									<div class="flex shrink-0 items-center gap-2.5">
										<a
											href={buildRecentFilterHref({ artist: artist.artistName })}
											aria-current={isSelected ? 'true' : undefined}
											aria-label={`Filter recent spins by ${artist.artistName}`}
											class="fs-meta fs-link-muted"
										>
											Filter
										</a>
										<span class="fs-meta fs-tabular font-semibold text-[var(--fs-accent)]">
											{artist.playCount}
										</span>
									</div>
								</div>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
								<div class="mt-1.5 ml-7 h-1.5 overflow-hidden rounded-full bg-[#1a2231]">
									<div
										class="fs-progress-bar-fill h-full rounded-full bg-[var(--fs-accent)]/75"
										style={`width: ${pct}%`}
									></div>
								</div>
							</li>
						{/each}
					</ol>
				{/if}
			</div>
		</div>

		<div class="mt-10">
			<div class="mb-4 flex items-baseline justify-between gap-3">
				<h3 class="fs-body font-semibold text-[var(--fs-ink)]">Top tracks</h3>
				{#if data.stats.chartTotals.tracks > data.stats.topTracks.length}
					<button
						type="button"
						onclick={(e) => openChartDrawer('tracks', e.currentTarget)}
						aria-label={`View all ${data.stats.chartTotals.tracks.toLocaleString()} top tracks`}
						class="fs-meta fs-link fs-tabular shrink-0 cursor-pointer"
					>
						View all ({data.stats.chartTotals.tracks.toLocaleString()})
					</button>
				{/if}
			</div>
			{#if data.stats.topTracks.length === 0}
				<div class="fs-panel fs-body p-6 text-[var(--fs-muted)]">
					No track spins recorded in this period yet.
				</div>
			{:else}
				<ol class="fs-panel grid grid-cols-1 gap-x-8 gap-y-2 p-4 md:grid-cols-2">
					{#each data.stats.topTracks as track, i (track.normalizedTrackKey)}
						{@const pct = Math.max(8, Math.round((track.playCount / maxTopTrackPlays) * 100))}
						{@const isSelected = data.filters.track === track.normalizedTrackKey}
						<li
							class={`-mx-2 min-w-0 rounded-lg px-2 py-2 ${
								isSelected ? 'bg-[var(--fs-surface-raised)]' : ''
							}`}
						>
							<!-- eslint-disable svelte/no-navigation-without-resolve -->
							<div class="flex items-baseline justify-between gap-3">
								<div class="min-w-0">
									<p class="fs-body flex items-baseline truncate font-medium text-[var(--fs-ink)]">
										<span
											class="fs-tabular mr-2.5 inline-block w-5 shrink-0 text-[var(--fs-muted)]"
										>
											{i + 1}.
										</span>
										<a
											href={trackHref(track.artistName, track.trackName)}
											class="fs-link truncate text-[var(--fs-ink)]"
										>
											{track.trackName}
										</a>
									</p>
									<p class="fs-meta ml-7 truncate text-[var(--fs-muted)]">
										<a href={artistHref(track.artistName)} class="fs-link-muted">
											{track.artistName}
										</a>
									</p>
								</div>
								<div class="flex shrink-0 items-center gap-2.5">
									<a
										href={buildRecentFilterHref({ track: track.normalizedTrackKey })}
										aria-current={isSelected ? 'true' : undefined}
										aria-label={`Filter recent spins by ${track.trackName}`}
										class="fs-meta fs-link-muted"
									>
										Filter
									</a>
									<span class="fs-meta fs-tabular font-semibold text-[var(--fs-accent)]">
										{track.playCount}
									</span>
								</div>
							</div>
							<!-- eslint-enable svelte/no-navigation-without-resolve -->
							<div class="mt-1.5 ml-7 h-1.5 overflow-hidden rounded-full bg-[#1a2231]">
								<div
									class="fs-progress-bar-fill h-full rounded-full bg-[var(--fs-warm)]/80"
									style={`width: ${pct}%`}
								></div>
							</div>
						</li>
					{/each}
				</ol>
			{/if}
		</div>
	</section>

	<!-- Current Rotation Crate -->
	{#if data.rotation.length > 0 || data.isOwner}
		<section class="mt-12">
			<div class="mb-4 flex flex-wrap items-baseline justify-between gap-3">
				<div>
					<h2 bind:this={rotationHeadingEl} tabindex="-1" class="fs-h2">Current rotation</h2>
					<p class="fs-meta mt-0.5 max-w-[65ch] text-[var(--fs-muted)]">
						Curated public record shelf (up to 10 albums) showing what you're spinning right now.
					</p>
				</div>
			</div>

			{#if data.rotation.length > 0}
				<div class="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-5">
					{#each data.rotation as item (item.id)}
						<article
							class="flex flex-col justify-between gap-2.5 rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface)] p-3"
						>
							<div class="min-w-0">
								<!-- eslint-disable svelte/no-navigation-without-resolve -->
								{#if item.albumHref}
									<a href={item.albumHref} class="flex min-w-0 flex-col">
										<AlbumArt
											src={item.coverUrl}
											alt=""
											seed={`${item.artistName}:${item.albumName}`}
											sizeClass="aspect-square w-full"
											roundedClass="rounded-lg"
										/>
										<span class="fs-body fs-link mt-2.5 truncate font-semibold">
											{item.albumName}
										</span>
									</a>
								{:else}
									<div class="flex min-w-0 flex-col">
										<AlbumArt
											src={item.coverUrl}
											alt=""
											seed={`${item.artistName}:${item.albumName}`}
											sizeClass="aspect-square w-full"
											roundedClass="rounded-lg"
										/>
										<span class="fs-body mt-2.5 truncate font-semibold text-[var(--fs-ink)]">
											{item.albumName}
										</span>
									</div>
								{/if}
								<p class="fs-meta mt-0.5 truncate text-[var(--fs-muted)]">
									{#if item.artistHref}
										<a href={item.artistHref} class="fs-link-muted">{item.artistName}</a>
									{:else}
										<span>{item.artistName}</span>
									{/if}
								</p>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
								{#if !item.albumHref && !item.artistHref}
									<span
										class="mt-1.5 inline-block rounded border border-[var(--fs-line)] bg-[var(--fs-surface-tint)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--fs-muted)]"
									>
										Unlinked entry
									</span>
								{/if}
								{#if item.note}
									<p class="fs-meta mt-1.5 break-words text-[var(--fs-muted)]">{item.note}</p>
								{/if}
							</div>
							{#if data.isOwner}
								<ActionButton
									{@attach rotationRemoveEls.attach(item.id)}
									type="button"
									pending={removingRotationId === item.id}
									pendingLabel="Removing…"
									onclick={() => removeFromRotation(item.id)}
									class="fs-meta min-h-8 self-start px-1.5 py-1 text-[var(--fs-muted)] hover:text-[var(--fs-danger)] disabled:cursor-not-allowed disabled:opacity-55"
								>
									Remove
								</ActionButton>
							{/if}
						</article>
					{/each}
				</div>
			{:else}
				<p class="fs-body text-[var(--fs-muted)]">
					Your rotation shelf is empty. Add up to 10 records you are loving right now.
				</p>
			{/if}

			{#if data.isOwner && data.rotation.length < 10}
				<form onsubmit={addToRotation} class="fs-panel mt-5 space-y-3 p-4">
					{#if !rotCustomMode}
						<div class="grid items-end gap-3 sm:grid-cols-12">
							<div class="sm:col-span-7">
								<LibraryEntityPicker
									id="rot-search"
									entityType="album"
									label="Album"
									defaultScope="me"
									selected={rotSelected}
									bind:query={rotSearchQuery}
									disabled={rotSaving}
									compact={true}
									onselect={(entity: CatalogEntitySelection) => {
										rotSelected = entity;
										rotMsg = null;
									}}
									onclear={() => {
										rotSelected = null;
									}}
									onusecustom={enterRotationCustomMode}
								/>
							</div>
							<FormField id="rot-note" label="Liner note (optional)" class="sm:col-span-3">
								<input
									id="rot-note"
									type="text"
									bind:value={rotNote}
									maxlength="140"
									autocapitalize="sentences"
									placeholder="Liner note (optional)"
									class="fs-input w-full"
								/>
							</FormField>
							<ActionButton
								type="submit"
								pending={rotSaving}
								pendingLabel="Adding…"
								disabled={rotSaving || !canAddRotation}
								class="fs-btn-primary sm:col-span-2"
							>
								Add record
							</ActionButton>
						</div>
					{:else}
						<div
							class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--fs-line)] bg-[var(--fs-surface-tint)] px-3 py-2"
						>
							<p class="fs-meta text-[var(--fs-muted)]">
								Custom entry — this record will display as plain text without catalog links.
							</p>
							<button
								type="button"
								onclick={exitRotationCustomMode}
								class="fs-link fs-meta shrink-0"
							>
								Search library instead
							</button>
						</div>
						<div class="grid items-end gap-3 sm:grid-cols-12">
							<FormField id="rot-artist" label="Artist" class="sm:col-span-3">
								<input
									id="rot-artist"
									type="text"
									bind:value={rotArtist}
									required
									autocapitalize="words"
									placeholder="e.g. Local Press"
									class="fs-input w-full"
								/>
							</FormField>
							<FormField id="rot-album" label="Album" class="sm:col-span-4">
								<input
									id="rot-album"
									type="text"
									bind:value={rotAlbum}
									required
									autocapitalize="words"
									placeholder="e.g. Midnight Demos"
									class="fs-input w-full"
								/>
							</FormField>
							<FormField id="rot-note" label="Liner note (optional)" class="sm:col-span-3">
								<input
									id="rot-note"
									type="text"
									bind:value={rotNote}
									maxlength="140"
									autocapitalize="sentences"
									placeholder="Up to 140 characters"
									class="fs-input w-full"
								/>
							</FormField>
							<ActionButton
								type="submit"
								pending={rotSaving}
								pendingLabel="Adding…"
								disabled={rotSaving || !canAddRotation}
								class="fs-btn-primary sm:col-span-2"
							>
								Add record
							</ActionButton>
						</div>
					{/if}
				</form>
			{/if}

			{#if data.isOwner && rotMsg}
				<p
					class="fs-meta mt-2 {rotMsg.isError
						? 'text-[var(--fs-danger)]'
						: 'text-[var(--fs-accent)]'}"
				>
					{rotMsg.text}
				</p>
			{/if}
		</section>
	{/if}

	<!-- Recent Spins -->
	<section id="recent-spins" class="mt-12 scroll-mt-24">
		<div class="mb-4 flex flex-wrap items-center justify-between gap-3">
			<h2 bind:this={recentSpinsHeadingEl} tabindex="-1" class="fs-h2">Recent spins</h2>
			{#if data.isOwner}
				<div class="flex flex-wrap items-center gap-3">
					<label class="fs-meta flex items-center gap-2 text-[var(--fs-muted)]">
						<input
							type="checkbox"
							bind:checked={alsoPostMastodon}
							class="accent-[var(--fs-accent)]"
						/>
						Cross-post shared spins to {data.profile.instanceDomain}
					</label>
					<!-- eslint-disable svelte/no-navigation-without-resolve -->
					<a
						href={`${resolve('/duplicates')}?from=profile`}
						class="fs-btn-ghost shrink-0 !py-1.5 !text-sm"
					>
						Clean duplicates
					</a>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
					<button
						type="button"
						onclick={(e) => openManualScrobble(e.currentTarget)}
						class="fs-btn-primary shrink-0 !py-1.5 !text-sm"
					>
						Log a spin
					</button>
				</div>
				{#if alsoPostMastodon}
					<fieldset
						class="fs-meta w-full space-y-1.5 rounded-[var(--fs-radius-md)] border border-[var(--fs-line)] bg-[var(--fs-surface-raised)] p-3 text-[var(--fs-muted)]"
					>
						<legend class="px-1 font-medium text-[var(--fs-ink)]">Cross-post mode</legend>
						<label class="flex cursor-pointer items-start gap-2">
							<input
								type="radio"
								name="recent-spins-mastodon-mode"
								value="boost"
								bind:group={spinMastodonMode}
								class="mt-0.5 accent-[var(--fs-accent)]"
							/>
							<span>
								<span class="font-medium text-[var(--fs-ink)]">Boost FediScrobble post</span>
								— Boosts your FediScrobble post on Mastodon so followers of both accounts only see it
								once.
							</span>
						</label>
						<label class="flex cursor-pointer items-start gap-2">
							<input
								type="radio"
								name="recent-spins-mastodon-mode"
								value="native"
								bind:group={spinMastodonMode}
								class="mt-0.5 accent-[var(--fs-accent)]"
							/>
							<span>
								<span class="font-medium text-[var(--fs-ink)]">Post natively to Mastodon</span>
								— Publishes a separate native post from your Mastodon account with cover art attached.
							</span>
						</label>
					</fieldset>
				{/if}
			{/if}
		</div>

		{#if activeFilterChips.length > 0}
			<div
				role="status"
				aria-label="Active recent spins filters"
				class="fs-panel mb-4 flex flex-wrap items-center justify-between gap-3 px-4 py-2.5"
			>
				<p class="fs-meta text-[var(--fs-muted)]">
					Filtering Recent spins by:
					{#each activeFilterChips as chip, i (`${chip.label}:${chip.value}`)}
						{#if i > 0}<span> · </span>{/if}
						<span class="font-medium text-[var(--fs-ink)]">
							{chip.label ? `${chip.label}: ${chip.value}` : chip.value}
						</span>
					{/each}
				</p>
				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				<a href={buildCursorHref({ clearFilters: true })} class="fs-meta fs-link shrink-0">
					{activeFilterChips.length > 1 ? 'Clear filters' : 'Clear filter'}
				</a>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			</div>
		{/if}

		{#if spinActionStatus}
			<StatusBanner
				message={spinActionStatus.text}
				tone={spinActionStatus.isError ? 'error' : 'success'}
				variant="box"
				class="mb-4"
			/>
		{:else if form && 'error' in form && form.error && form.action !== 'addScrobble' && form.action !== 'addAlbumScrobbles' && !(form.action === 'editScrobble' && editingId)}
			<div
				role="alert"
				class="fs-meta mb-4 rounded-xl border border-[var(--fs-danger)]/50 bg-[var(--fs-surface)] px-4 py-2.5 text-[var(--fs-danger)]"
			>
				{form.error}
			</div>
		{/if}

		<form
			method="GET"
			action={profileBasePath}
			aria-label="Filter recent spins"
			class="fs-panel mb-4 flex flex-wrap items-center gap-3 p-3 lg:flex-nowrap"
		>
			{#if data.period !== '7d' || page.url.searchParams.has('period')}
				<input type="hidden" name="period" value={data.period} />
			{/if}
			{#if data.filters.artist}
				<input type="hidden" name="artist" value={data.filters.artist} />
			{/if}
			{#if data.filters.release}
				<input type="hidden" name="release" value={data.filters.release} />
			{/if}
			{#if data.filters.track}
				<input type="hidden" name="track" value={data.filters.track} />
			{/if}
			<div class="relative min-w-[220px] flex-1">
				<svg
					aria-hidden="true"
					viewBox="0 0 20 20"
					fill="none"
					stroke="currentColor"
					stroke-width="1.75"
					class="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--fs-muted)]"
				>
					<circle cx="9" cy="9" r="5.75" />
					<path stroke-linecap="round" d="M13.5 13.5 17 17" />
				</svg>
				<input
					type="search"
					name="q"
					value={data.filters.q}
					maxlength="100"
					aria-label="Search artist, track, or album"
					placeholder="Search artist, track, or album"
					class="fs-input w-full !pl-9"
				/>
			</div>
			<div
				class="flex items-center gap-2 rounded-[0.625rem] border border-[var(--fs-control-border)] bg-[#0d1118] px-3 py-1.5 transition-colors focus-within:border-[var(--fs-accent)]"
			>
				<label for="recent-from" class="fs-meta shrink-0 text-[var(--fs-muted)]">From</label>
				<input
					id="recent-from"
					name="from"
					type="date"
					value={data.filters.from}
					class="fs-tabular border-0 bg-transparent p-0 text-sm text-[var(--fs-ink)]"
				/>
			</div>
			<div
				class="flex items-center gap-2 rounded-[0.625rem] border border-[var(--fs-control-border)] bg-[#0d1118] px-3 py-1.5 transition-colors focus-within:border-[var(--fs-accent)]"
			>
				<label for="recent-to" class="fs-meta shrink-0 text-[var(--fs-muted)]">To</label>
				<input
					id="recent-to"
					name="to"
					type="date"
					value={data.filters.to}
					class="fs-tabular border-0 bg-transparent p-0 text-sm text-[var(--fs-ink)]"
				/>
			</div>
			<div class="ml-auto flex items-center gap-2.5 lg:ml-0">
				<button type="submit" class="fs-btn-primary shrink-0 !py-2">Apply</button>
				{#if data.filters.hasActiveFilters}
					<!-- eslint-disable svelte/no-navigation-without-resolve -->
					<a
						href={buildCursorHref({ clearFilters: true })}
						class="fs-meta shrink-0 px-2 py-1 font-medium text-[var(--fs-muted)] transition-colors hover:text-[var(--fs-ink)]"
					>
						Clear filters
					</a>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
				{/if}
			</div>
		</form>

		{#if data.stats.recentScrobbles.length === 0}
			<div class="fs-panel fs-body p-6 text-[var(--fs-muted)]">
				{#if data.filters.hasActiveFilters}
					<p>No spins match your current filters.</p>
					<!-- eslint-disable svelte/no-navigation-without-resolve -->
					<a
						href={buildCursorHref({ clearFilters: true })}
						class="fs-meta fs-link mt-2 inline-block"
					>
						Reset filters
					</a>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
				{:else if data.stats.recentPagination.isCursorActive}
					<p>No spins found in this range.</p>
					<!-- eslint-disable svelte/no-navigation-without-resolve -->
					<a href={buildCursorHref({})} class="fs-meta fs-link mt-2 inline-block">
						<span aria-hidden="true">←</span> Back to latest spins
					</a>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
				{:else}
					<div class="flex flex-wrap items-center justify-between gap-3">
						<p>No spins recorded yet.</p>
						{#if data.isOwner}
							<button
								type="button"
								onclick={(e) => openManualScrobble(e.currentTarget)}
								class="fs-btn-primary shrink-0 !py-1.5 !text-sm"
							>
								Log a spin
							</button>
						{/if}
					</div>
				{/if}
			</div>
		{:else}
			{#if data.isOwner}
				<div
					role={selectedCount > 0 ? 'region' : undefined}
					aria-label={selectedCount > 0 ? 'Bulk selection actions' : undefined}
					class={selectedCount > 0
						? 'sticky top-[var(--fs-header-offset)] z-20 mb-3 rounded-xl border border-[var(--fs-accent)]/45 bg-[var(--fs-surface-raised)]/95 px-4 py-2.5 shadow-lg backdrop-blur-sm'
						: 'mb-3 px-1'}
				>
					<div class="flex flex-wrap items-center justify-between gap-3">
						<div class="flex items-center gap-4">
							<label
								class="fs-meta inline-flex min-h-8 cursor-pointer items-center gap-2.5 select-none {selectedCount >
								0
									? 'font-medium text-[var(--fs-ink)]'
									: 'text-[var(--fs-muted)] hover:text-[var(--fs-ink)]'}"
							>
								<input
									bind:this={selectAllCheckboxEl}
									type="checkbox"
									checked={allOnPageSelected}
									indeterminate={someOnPageSelected && !allOnPageSelected}
									onchange={toggleSelectAllOnPage}
									disabled={bulkDeleting || bulkEditing}
									class="h-4 w-4 rounded accent-[var(--fs-accent)]"
								/>
								<span>Select all on page</span>
							</label>
							{#if selectedCount > 0}
								<span class="fs-meta fs-tabular font-semibold text-[var(--fs-accent)]">
									{selectedCount} selected
								</span>
							{/if}
						</div>

						{#if selectedCount > 0}
							<div class="flex flex-wrap items-center gap-2">
								{#if bulkConfirmDelete}
									<div
										role="group"
										aria-label="Confirm bulk delete"
										class="flex flex-wrap items-center gap-2"
									>
										<span class="fs-meta text-[var(--fs-muted)]">
											Delete {selectedCount}
											{selectedCount === 1 ? 'spin' : 'spins'}?
										</span>
										<ActionButton
											type="button"
											pending={bulkDeleting}
											pendingLabel="Deleting…"
											onclick={() => void submitBulkDelete()}
											onkeydown={handleBulkDeleteConfirmKeydown}
											class="fs-btn-ghost shrink-0 !border-[var(--fs-danger)]/70 !px-3 !py-1 !text-xs !text-[var(--fs-danger)] hover:!bg-[var(--fs-danger)]/15"
										>
											Confirm delete
										</ActionButton>
										<button
											bind:this={bulkCancelDeleteBtnEl}
											type="button"
											disabled={bulkDeleting}
											onclick={() => void cancelBulkDeleteConfirm()}
											onkeydown={handleBulkDeleteConfirmKeydown}
											class="fs-btn-ghost shrink-0 !px-2.5 !py-1 !text-xs"
										>
											Cancel
										</button>
									</div>
								{:else}
									<button
										bind:this={bulkEditTriggerEl}
										type="button"
										disabled={bulkDeleting || bulkEditing}
										aria-expanded={bulkEditOpen}
										aria-controls={bulkEditOpen ? 'bulk-edit-scrobbles-panel' : undefined}
										onclick={() => void toggleBulkEdit()}
										class="fs-btn-ghost shrink-0 !px-3 !py-1 !text-xs {bulkEditOpen
											? '!border-[var(--fs-accent)]/65 !bg-[var(--fs-accent)]/14 !text-[var(--fs-accent)]'
											: ''}"
									>
										Edit selected
									</button>
									<button
										bind:this={bulkDeleteTriggerEl}
										type="button"
										disabled={bulkDeleting || bulkEditing}
										onclick={() => void openBulkDeleteConfirm()}
										class="fs-btn-ghost shrink-0 !border-[var(--fs-danger)]/60 !px-3 !py-1 !text-xs !text-[var(--fs-danger)] hover:!bg-[var(--fs-danger)]/15"
									>
										Delete selected
									</button>
									<button
										type="button"
										disabled={bulkDeleting || bulkEditing}
										onclick={() => clearSelection({ restoreFocus: true })}
										class="fs-meta shrink-0 rounded-lg px-2.5 py-1 text-[var(--fs-muted)] transition-colors hover:bg-[var(--fs-surface)] hover:text-[var(--fs-ink)]"
									>
										Clear selection
									</button>
								{/if}
							</div>
						{/if}
					</div>
					{#if selectedCount > 0 && bulkError && !bulkEditOpen}
						<p role="alert" class="fs-meta mt-2 text-[var(--fs-danger)]">{bulkError}</p>
					{/if}
				</div>

				{#if selectedCount > 0 && bulkEditOpen}
					<div
						id="bulk-edit-scrobbles-panel"
						class="fs-panel mb-3 bg-[var(--fs-surface-raised)] p-4"
					>
						<form onsubmit={(e) => void submitBulkEdit(e)} novalidate>
							<div class="mb-3">
								<h3 class="fs-body font-semibold text-[var(--fs-ink)]">
									Edit {selectedCount} selected {selectedCount === 1 ? 'spin' : 'spins'}
								</h3>
								<p class="fs-meta text-[var(--fs-muted)]">
									Leave a field blank to keep each spin’s existing value.
								</p>
							</div>
							<InlineScrobbleEditor
								mode="bulk"
								idPrefix="bulk-edit"
								bind:track={bulkEditTrack}
								bind:artist={bulkEditArtist}
								bind:album={bulkEditAlbum}
								bind:albumArtist={bulkEditAlbumArtist}
								bind:recordingMbid={bulkEditRecordingMbid}
								bind:releaseMbid={bulkEditReleaseMbid}
								bind:isrc={bulkEditIsrc}
								bind:rememberRule={bulkRememberRule}
								bind:trackInputEl={bulkEditTrackInputEl}
								saving={bulkEditing}
								error={bulkError}
								errorId="bulk-edit-error"
								disableTrackSpecificCatalogIds={!selectedShareMatchingTrack}
								rememberRuleDisabled={!selectedShareMatchingTrack || !bulkEditHasTextField}
								rememberRuleDisabledReason={bulkRememberRuleDisabledReason}
								linkerInitialQuery={bulkLinkerInitialQuery}
								oncancel={() => void cancelBulkEdit()}
							/>
						</form>
					</div>
				{/if}
			{/if}
			<ul class="fs-panel divide-y divide-[var(--fs-line)]">
				{#each data.stats.recentScrobbles as item (item.id)}
					<li
						class="px-4 py-3.5 transition-colors {editingId === item.id
							? 'bg-[var(--fs-surface-raised)]/40'
							: data.isOwner && selectedSet.has(item.id)
								? 'bg-[var(--fs-surface-raised)]/25'
								: ''}"
					>
						<div
							class="flex flex-col gap-2.5 sm:flex-row sm:items-start sm:justify-between sm:gap-4"
						>
							<div class="flex min-w-0 items-start gap-3.5">
								{#if data.isOwner}
									<label
										class="mt-0.5 inline-flex min-h-7 min-w-7 shrink-0 cursor-pointer items-center justify-center"
									>
										<input
											type="checkbox"
											checked={selectedSet.has(item.id)}
											onchange={() => toggleSelectRow(item.id)}
											disabled={bulkDeleting || bulkEditing}
											aria-label={`Select ${item.trackName} by ${item.artistName}`}
											class="h-4 w-4 rounded accent-[var(--fs-accent)]"
										/>
									</label>
								{/if}
								<AlbumArt
									src={item.coverUrl}
									alt=""
									seed={`${item.artistName}:${item.albumName || item.trackName}`}
									sizeClass="h-11 w-11"
								/>
								<div class="min-w-0 flex-1">
									<!-- eslint-disable svelte/no-navigation-without-resolve -->
									<p class="fs-body font-semibold [overflow-wrap:anywhere] text-[var(--fs-ink)]">
										<a
											href={trackHref(item.artistName, item.trackName)}
											class="fs-link text-[var(--fs-ink)]"
										>
											{item.trackName}
										</a>
									</p>
									<p class="fs-meta [overflow-wrap:anywhere] text-[var(--fs-muted)]">
										<a href={artistHref(item.artistName)} class="fs-link-muted">
											{item.artistName}
										</a>
										{#if item.albumName}
											<span aria-hidden="true"> · </span>
											<a href={albumHref(item.artistName, item.albumName)} class="fs-link-muted">
												{item.albumName}
											</a>
										{/if}
									</p>
									<!-- eslint-enable svelte/no-navigation-without-resolve -->
								</div>
							</div>
							<div
								class="flex flex-wrap items-center justify-between gap-3 pl-[3.625rem] sm:shrink-0 sm:justify-end sm:pl-0"
							>
								<div class="fs-meta text-[var(--fs-muted)] sm:order-2 sm:text-right">
									<p class="fs-tabular">
										<!-- eslint-disable svelte/no-navigation-without-resolve -->
										<a
											href={`${profileBasePath}/listens/${encodeURIComponent(item.id)}`}
											title={formatUtcTimestamp(item.listenedAt)}
											class="fs-link-muted"
										>
											<time datetime={formatUtcTimestamp(item.listenedAt)}>
												{formatTimeAgo(item.listenedAt)}
											</time>
										</a>
										<!-- eslint-enable svelte/no-navigation-without-resolve -->
									</p>
									<p>
										{formatScrobbleSource(item.source)}{item.visibility !== 'public'
											? ` · ${item.visibility}`
											: ''}
									</p>
								</div>
								{#if data.isOwner}
									{@const isRowObsession = isSameObsessionTrack(displayedActiveObsession, {
										artist: item.artistName,
										track: item.trackName
									})}
									<div class="flex flex-wrap items-center gap-1.5 sm:order-1">
										<form
											method="POST"
											action={buildActionHref('toggleLove')}
											use:enhance={() => {
												lovingKey = item.id;
												spinActionStatus = null;
												return async ({ result, update }) => {
													try {
														await update({ reset: false });
														if (result.type === 'success') {
															const loved = Boolean(
																(result.data as { loved?: boolean } | undefined)?.loved
															);
															const msg = loved
																? `Loved ${item.trackName} by ${item.artistName}.`
																: `Removed ${item.trackName} by ${item.artistName} from loved tracks.`;
															announcePolite(msg);
														} else if (result.type === 'failure') {
															const msg =
																(result.data as { error?: string } | undefined)?.error ??
																'Could not update loved track.';
															spinActionStatus = { text: msg, isError: true };
														}
													} finally {
														lovingKey = null;
													}
												};
											}}
										>
											<input type="hidden" name="scrobbleId" value={item.id} />
											<input type="hidden" name="score" value={item.isLoved ? '0' : '1'} />
											<ActionButton
												type="submit"
												pending={lovingKey === item.id}
												pendingLabel="Saving…"
												disabled={deletingKey === item.id ||
													savingEditId === item.id ||
													bulkDeleting ||
													bulkEditing}
												aria-pressed={item.isLoved}
												aria-label={`Love ${item.trackName} by ${item.artistName}`}
												class="fs-btn-ghost shrink-0 !px-2.5 !py-1 !text-xs"
											>
												<span class="inline-flex shrink-0 items-center" aria-hidden="true">
													{item.isLoved ? '♥' : '♡'}
												</span>
												<span>Love</span>
											</ActionButton>
										</form>

										<button
											type="button"
											disabled={deletingKey === item.id ||
												savingEditId === item.id ||
												bulkDeleting ||
												bulkEditing}
											aria-pressed={isRowObsession}
											aria-label={isRowObsession
												? `Edit current obsession ${item.trackName} by ${item.artistName}`
												: `Set ${item.trackName} by ${item.artistName} as obsession`}
											onclick={(e) =>
												openObsessionModal(
													{
														artist: item.artistName,
														track: item.trackName,
														album: item.albumName || null,
														recordingMbid: item.recordingMbid ?? null,
														coverUrl: item.coverUrl ?? null
													},
													e.currentTarget
												)}
											class="fs-btn-ghost shrink-0 !px-2.5 !py-1 !text-xs {isRowObsession
												? '!border-[var(--fs-gold)]/55 !text-[var(--fs-gold)]'
												: ''}"
										>
											<span
												class="inline-flex shrink-0 items-center {isRowObsession
													? 'text-[var(--fs-gold)]'
													: ''}"
												aria-hidden="true"
											>
												{isRowObsession ? '★' : '☆'}
											</span>
											<span>Obsession</span>
										</button>

										<button
											use:registerEditButton={item.id}
											type="button"
											disabled={deletingKey === item.id ||
												savingEditId === item.id ||
												bulkDeleting ||
												bulkEditing}
											aria-expanded={editingId === item.id}
											aria-controls={editingId === item.id
												? `edit-scrobble-panel-${item.id}`
												: undefined}
											aria-label={`Edit ${item.trackName} by ${item.artistName}`}
											onclick={() => {
												void openEdit(item);
											}}
											class="fs-btn-ghost shrink-0 !px-2.5 !py-1 !text-xs {editingId === item.id
												? '!border-[var(--fs-accent)]/65 !bg-[var(--fs-accent)]/14 !text-[var(--fs-accent)]'
												: ''}"
										>
											Edit
										</button>

										<ActionButton
											type="button"
											pending={sharingKey === item.id}
											pendingLabel="Sharing…"
											disabled={deletingKey === item.id ||
												savingEditId === item.id ||
												bulkDeleting ||
												bulkEditing}
											onclick={() => shareSpin({ scrobbleId: item.id, key: item.id })}
											class="fs-btn-ghost shrink-0 !px-2.5 !py-1 !text-xs"
										>
											Share spin
										</ActionButton>

										{#if confirmDeleteId === item.id}
											<form
												method="POST"
												action={buildActionHref('deleteScrobble')}
												class="inline-flex items-center gap-1.5"
												use:enhance={() => {
													const deletedId = item.id;
													const deletedIndex = data.stats.recentScrobbles.findIndex(
														(scrobble) => scrobble.id === deletedId
													);
													deletingKey = deletedId;
													spinActionStatus = null;
													return async ({ result, update }) => {
														let focusMode: 'deleted' | 'failed' | null = null;
														try {
															await update({ reset: false });
															if (result.type === 'success') {
																confirmDeleteId = null;
																const msg = `Deleted ${item.trackName} by ${item.artistName} from listening history.`;
																spinActionStatus = { text: msg, isError: false };
																focusMode = 'deleted';
															} else if (result.type === 'failure') {
																const msg =
																	(result.data as { error?: string } | undefined)?.error ??
																	'Could not delete scrobble.';
																spinActionStatus = { text: msg, isError: true };
																focusMode = 'failed';
															}
														} finally {
															deletingKey = null;
														}

														if (focusMode === 'deleted') {
															await focusAfterRemoval({
																remainingIds: data.stats.recentScrobbles.map((entry) => entry.id),
																deletedIndex,
																registry: deleteButtonEls,
																fallback: recentSpinsHeadingEl
															});
														} else if (focusMode === 'failed') {
															await tick();
															if (confirmDeleteId === deletedId) {
																cancelDeleteBtn?.focus();
															}
														}
													};
												}}
											>
												<input type="hidden" name="scrobbleId" value={item.id} />
												<ActionButton
													type="submit"
													pending={deletingKey === item.id}
													pendingLabel="Deleting…"
													class="fs-btn-ghost shrink-0 !border-[var(--fs-danger)]/70 !px-2.5 !py-1 !text-xs !text-[var(--fs-danger)] hover:!bg-[var(--fs-danger)]/15"
												>
													Confirm delete
												</ActionButton>
												<button
													bind:this={cancelDeleteBtn}
													type="button"
													disabled={deletingKey === item.id}
													onclick={() => {
														void cancelDeleteConfirm(item.id);
													}}
													class="fs-btn-ghost shrink-0 !px-2 !py-1 !text-xs"
												>
													Cancel
												</button>
											</form>
										{:else}
											<button
												use:registerDeleteButton={item.id}
												type="button"
												disabled={deletingKey === item.id ||
													savingEditId === item.id ||
													bulkDeleting ||
													bulkEditing}
												onclick={() => {
													void openDeleteConfirm(item.id);
												}}
												aria-label={`Delete ${item.trackName} by ${item.artistName}`}
												class="fs-btn-ghost shrink-0 !px-2.5 !py-1 !text-xs hover:!border-[var(--fs-danger)]/60 hover:!text-[var(--fs-danger)]"
											>
												Delete
											</button>
										{/if}
									</div>
								{/if}
							</div>
						</div>

						{#if data.isOwner && editingId === item.id}
							<div
								id={`edit-scrobble-panel-${item.id}`}
								class="mt-3.5 rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)] p-4"
							>
								<form
									method="POST"
									action={buildActionHref('editScrobble')}
									novalidate
									use:enhance={() => {
										const editedId = item.id;
										savingEditId = editedId;
										editError = null;
										spinActionStatus = null;
										return async ({ result, update }) => {
											let focusTarget: 'edit-btn' | 'track' | 'artist' | null = null;
											try {
												await update({ reset: false });
												if (result.type === 'success') {
													const resData = result.data as
														| {
																trackName?: string;
																artistName?: string;
																bulkUpdated?: number;
																ruleId?: string | null;
														  }
														| undefined;
													const updatedTrack = resData?.trackName ?? editTrack.trim();
													const updatedArtist = resData?.artistName ?? editArtist.trim();
													const bulkUpdated = resData?.bulkUpdated ?? 0;
													const ruleSaved = Boolean(resData?.ruleId);
													editingId = null;
													editError = null;
													const parts = [`Updated ${updatedTrack} by ${updatedArtist}.`];
													if (bulkUpdated > 0) {
														parts.push(
															`${bulkUpdated} matching ${bulkUpdated === 1 ? 'listen' : 'listens'} updated.`
														);
													}
													if (ruleSaved) {
														parts.push('Edit rule saved.');
													}
													const msg = parts.join(' ');
													spinActionStatus = { text: msg, isError: false };
													focusTarget = 'edit-btn';
												} else if (result.type === 'failure') {
													const msg =
														(result.data as { error?: string } | undefined)?.error ??
														'Could not save scrobble changes.';
													editError = msg;
													announceAssertive(msg);
													if (result.status === 422) {
														await invalidateAll();
													}
													focusTarget = !editTrack.trim()
														? 'track'
														: !editArtist.trim()
															? 'artist'
															: 'track';
												} else if (result.type === 'error') {
													const msg = 'Could not save scrobble changes.';
													editError = msg;
													announceAssertive(msg);
													focusTarget = 'track';
												}
											} finally {
												savingEditId = null;
											}

											if (focusTarget === 'edit-btn') {
												await tick();
												const editBtn = editButtonEls.get(editedId);
												if (editBtn) {
													editBtn.focus();
												} else {
													recentSpinsHeadingEl?.focus();
												}
											} else if (focusTarget === 'artist') {
												await tick();
												if (editingId === editedId) {
													editArtistInputEl?.focus();
												}
											} else if (focusTarget === 'track') {
												await tick();
												if (editingId === editedId) {
													editTrackInputEl?.focus();
												}
											}
										};
									}}
								>
									<input type="hidden" name="scrobbleId" value={item.id} />
									<InlineScrobbleEditor
										mode="single"
										idPrefix={`edit-${item.id}`}
										bind:track={editTrack}
										bind:artist={editArtist}
										bind:album={editAlbum}
										bind:albumArtist={editAlbumArtist}
										bind:recordingMbid={editRecordingMbid}
										bind:releaseMbid={editReleaseMbid}
										bind:isrc={editIsrc}
										bind:applyToMatching={editApplyToMatching}
										bind:rememberRule={editRememberRule}
										bind:trackInputEl={editTrackInputEl}
										bind:artistInputEl={editArtistInputEl}
										saving={savingEditId === item.id}
										error={editError}
										errorId={`edit-error-${item.id}`}
										oncancel={() => void cancelEdit(item.id)}
									/>
								</form>
							</div>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}

		{#if data.stats.recentPagination.hasOlder || data.stats.recentPagination.hasNewer || data.stats.recentPagination.isCursorActive}
			<nav
				aria-label="Recent spins pagination"
				class="mt-4 flex flex-wrap items-center justify-between gap-3"
			>
				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				<div class="flex items-center gap-3">
					{#if data.stats.recentPagination.hasNewer && data.stats.recentPagination.newerCursor !== null}
						<a
							href={buildCursorHref({ minTs: data.stats.recentPagination.newerCursor })}
							class="fs-btn-ghost"
						>
							<span aria-hidden="true">←</span> Newer
						</a>
					{:else}
						<button type="button" disabled class="fs-btn-ghost">
							<span aria-hidden="true">←</span> Newer
						</button>
					{/if}

					{#if data.stats.recentPagination.isCursorActive}
						<a href={buildCursorHref({})} class="fs-meta fs-link"> Latest spins </a>
					{/if}
				</div>

				<div class="flex flex-wrap items-center gap-2.5">
					{#if data.calendarMonths.length > 0}
						<div
							class="flex items-center gap-2 rounded-[0.625rem] border border-[var(--fs-control-border)] bg-[var(--fs-surface-raised)] px-3 py-1.5 transition-colors focus-within:border-[var(--fs-accent)]"
						>
							<label for="recent-jump-month" class="fs-meta shrink-0 text-[var(--fs-muted)]">
								Jump to month
							</label>
							<select
								id="recent-jump-month"
								onchange={handleJumpMonthChange}
								class="fs-tabular border-0 bg-transparent p-0 text-sm text-[var(--fs-ink)]"
							>
								<option value="">Select month…</option>
								{#each data.calendarMonths as cm (`${cm.year}-${cm.month}`)}
									<option value={`${cm.year}-${String(cm.month).padStart(2, '0')}`}>
										{formatCalendarMonthLabel(cm)}
									</option>
								{/each}
							</select>
						</div>
					{/if}

					<form
						method="GET"
						action={profileBasePath}
						onsubmit={handleJumpDateSubmit}
						class="flex items-center gap-2 rounded-[0.625rem] border border-[var(--fs-control-border)] bg-[var(--fs-surface-raised)] px-3 py-1.5 transition-colors focus-within:border-[var(--fs-accent)]"
					>
						{#if data.period !== '7d' || page.url.searchParams.has('period')}
							<input type="hidden" name="period" value={data.period} />
						{/if}
						{#if data.filters.q}
							<input type="hidden" name="q" value={data.filters.q} />
						{/if}
						{#if data.filters.fromParam}
							<input type="hidden" name="from" value={data.filters.fromParam} />
						{/if}
						{#if data.filters.toParam}
							<input type="hidden" name="to" value={data.filters.toParam} />
						{/if}
						<label for="recent-jump-date" class="fs-meta shrink-0 text-[var(--fs-muted)]">
							Jump to date
						</label>
						<input
							id="recent-jump-date"
							name="jump_date"
							type="date"
							value={data.filters.jumpDate}
							min={oldestDateStr}
							max={todayDateStr}
							class="fs-tabular border-0 bg-transparent p-0 text-sm text-[var(--fs-ink)]"
						/>
						<button type="submit" class="fs-btn-ghost min-h-8 !px-2.5 !py-1 !text-xs">Go</button>
					</form>
				</div>

				<div class="flex items-center gap-2.5">
					{#if data.stats.recentPagination.hasOlder && data.stats.recentPagination.olderCursor !== null}
						<a
							href={buildCursorHref({ maxTs: data.stats.recentPagination.olderCursor })}
							class="fs-btn-ghost"
						>
							Older <span aria-hidden="true">→</span>
						</a>
					{:else}
						<button type="button" disabled class="fs-btn-ghost">
							Older <span aria-hidden="true">→</span>
						</button>
					{/if}

					{#if data.stats.recentPagination.hasOlder}
						<a href={buildCursorHref({ jump: 'oldest' })} class="fs-btn-ghost">Oldest</a>
					{:else}
						<button type="button" disabled class="fs-btn-ghost">Oldest</button>
					{/if}
				</div>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			</nav>
		{/if}
	</section>

	<!-- Recent Likes -->
	{#if data.recentLikes.totalCount > 0}
		<section class="mt-12">
			<div class="mb-4 flex flex-wrap items-baseline justify-between gap-3">
				<div>
					<h2 class="fs-h2">Recent likes</h2>
					<p class="fs-meta mt-0.5 text-[var(--fs-muted)]">
						Tracks loved on FediScrobble web, Android, Pano Scrobbler, Web Scrobbler, or
						ListenBrainz clients.
					</p>
				</div>
				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				<a href={`${profileBasePath}/likes`} class="fs-meta fs-link">
					View all {data.recentLikes.totalCount.toLocaleString()} likes
					<span aria-hidden="true">→</span>
				</a>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			</div>

			<ul class="fs-panel divide-y divide-[var(--fs-line)]">
				{#each data.recentLikes.items as item (item.normalizedTrackKey)}
					<li
						class="flex flex-col gap-1.5 px-4 py-3.5 sm:flex-row sm:items-start sm:justify-between sm:gap-4"
					>
						<div class="flex min-w-0 items-start gap-3.5">
							<AlbumArt
								src={item.coverUrl}
								alt=""
								seed={`${item.artistName}:${item.albumName || item.trackName}`}
								sizeClass="h-11 w-11"
							/>
							<div class="min-w-0 flex-1">
								<!-- eslint-disable svelte/no-navigation-without-resolve -->
								<p class="fs-body font-semibold [overflow-wrap:anywhere] text-[var(--fs-ink)]">
									<span class="mr-1.5 text-[var(--fs-accent)]" aria-hidden="true">♥</span>
									<a
										href={trackHref(item.artistName, item.trackName)}
										class="fs-link text-[var(--fs-ink)]"
									>
										{item.trackName}
									</a>
								</p>
								<p class="fs-meta [overflow-wrap:anywhere] text-[var(--fs-muted)]">
									<a href={artistHref(item.artistName)} class="fs-link-muted">{item.artistName}</a>
									{#if item.albumName}
										<span aria-hidden="true"> · </span>
										<a href={albumHref(item.artistName, item.albumName)} class="fs-link-muted">
											{item.albumName}
										</a>
									{/if}
								</p>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
							</div>
						</div>
						<p class="fs-meta fs-tabular shrink-0 pl-[3.625rem] text-[var(--fs-muted)] sm:pl-0">
							{formatTimeAgo(item.createdAt)}
						</p>
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	<!-- Collage & Live Badge -->
	<section class="mt-12">
		<div class="mb-4 flex flex-wrap items-baseline justify-between gap-3">
			<h2 class="fs-h2">Collage &amp; live embeds</h2>
			{#if data.isOwner}
				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				<a href={`${resolve('/settings')}?tab=collage`} class="fs-meta fs-link">
					Publish collage, configure digest &amp; embeds in Settings
					<span aria-hidden="true">→</span>
				</a>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			{/if}
		</div>

		<div class="fs-panel grid grid-cols-1 gap-8 p-6 lg:grid-cols-12">
			<div class="min-w-0 lg:col-span-6">
				<CollagePreview
					src={collageImageUrl}
					alt={`${collageSize}x${collageSize} top albums collage for ${data.profile.handle}`}
				/>
			</div>
			<div class="min-w-0 space-y-5 lg:col-span-6">
				<div class="flex flex-wrap items-center justify-between gap-3">
					<h3 class="fs-body font-semibold text-[var(--fs-ink)]">Album cover collage</h3>
					<div class="fs-meta flex flex-wrap items-center gap-3">
						<label class="flex items-center gap-2 text-[var(--fs-muted)]">
							<span>Grid size</span>
							<select bind:value={collageSize} class="fs-input fs-meta py-1">
								<option value={3}>3x3</option>
								<option value={4}>4x4</option>
								<option value={5}>5x5</option>
							</select>
						</label>
						<label class="flex items-center gap-1.5 text-[var(--fs-muted)]">
							<input
								type="checkbox"
								bind:checked={collageLabels}
								class="accent-[var(--fs-accent)]"
							/>
							Titles
						</label>
					</div>
				</div>
				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				<a
					href={collageImageUrl}
					download={`fediscrobble-${data.profile.username}-${collageSize}x${collageSize}-${data.period}.png`}
					class="fs-btn-ghost"
				>
					Download collage PNG
				</a>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->

				<div class="border-t border-[var(--fs-line)] pt-5">
					<h3 class="fs-body font-semibold text-[var(--fs-ink)]">Live listening badge</h3>
					<img
						src={`/api/v1/actors/${encodeURIComponent(data.profile.username)}/badge.svg`}
						alt={`Live listening badge for ${data.profile.handle}`}
						class="mt-3 h-8"
					/>
					<p class="fs-meta mt-3 text-[var(--fs-muted)]">
						Public JSON endpoint:
						<code class="font-mono break-all text-[var(--fs-ink)]">{nowPlayingApiUrl}</code>
					</p>
				</div>
			</div>
		</div>
	</section>
</main>

<TopChartDrawer
	open={chartDrawerCategory !== null}
	category={chartDrawerCategory}
	period={data.period}
	username={data.profile.username}
	triggerEl={chartDrawerTriggerEl}
	buildArtistHref={(artistName: string) => buildRecentFilterHref({ artist: artistName })}
	buildAlbumHref={(releaseId: string) => buildRecentFilterHref({ release: releaseId })}
	buildTrackHref={(trackKey: string) => buildRecentFilterHref({ track: trackKey })}
	onclose={closeChartDrawer}
/>

{#if data.isOwner}
	<ManualScrobbleModal
		open={isManualScrobbleOpen}
		actionHref={buildActionHref('addScrobble')}
		albumActionHref={buildActionHref('addAlbumScrobbles')}
		defaultVisibility={data.defaultVisibility ?? 'public'}
		triggerEl={manualScrobbleTriggerEl}
		serverError={manualFormError}
		serverDuplicate={manualFormDuplicate}
		serverValues={manualFormValues}
		onclose={closeManualScrobble}
		onrecorded={handleManualScrobbleRecorded}
		onalbumrecorded={handleAlbumScrobblesRecorded}
	/>

	{#if obsessionModalTrack}
		<ObsessionModal
			open={obsessionModalOpen}
			track={obsessionModalTrack}
			currentObsession={displayedActiveObsession}
			defaultVisibility={data.defaultVisibility ?? 'public'}
			triggerEl={obsessionTriggerEl}
			onclose={() => {
				obsessionModalOpen = false;
			}}
			onsaved={handleObsessionSaved}
			oncleared={handleObsessionCleared}
		/>
	{/if}
{/if}
