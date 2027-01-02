<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import { announceAssertive, announcePolite } from '#lib/announcer.svelte';
	import AlbumArt from '#lib/components/AlbumArt.svelte';
	import PaginationControls from '#lib/components/PaginationControls.svelte';
	import ProfileSubpageHeader from '#lib/components/ProfileSubpageHeader.svelte';
	import { albumHref, artistHref, trackHref } from '#lib/entity-urls';
	import { createFocusRegistry, focusAfterRemoval } from '#lib/focus';
	import { getProfileBasePath } from '#lib/profile-navigation';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form?: ActionData } = $props();
	let unlikingKey = $state<string | null>(null);
	let actionStatus = $state<{ text: string; isError: boolean } | null>(null);
	const unlikeButtonEls = createFocusRegistry<HTMLButtonElement>();
	let likesHeadingEl = $state<HTMLHeadingElement | null>(null);

	let profileBasePath = $derived(getProfileBasePath(page.url.pathname, data.profile));

	let unlikeActionHref = $derived(data.page > 1 ? `?/unlike&page=${data.page}` : '?/unlike');

	function formatTimeAgo(date: Date | string): string {
		const ms = Date.now() - new Date(date).getTime();
		const mins = Math.max(0, Math.floor(ms / 60_000));
		if (mins < 1) return 'just now';
		if (mins < 60) return `${mins}m ago`;
		const hrs = Math.floor(mins / 60);
		if (hrs < 24) return `${hrs}h ago`;
		const days = Math.floor(hrs / 24);
		if (days < 30) return `${days}d ago`;
		return new Date(date).toLocaleDateString();
	}
</script>

<svelte:head>
	<title>Likes — {data.profile.displayName || data.profile.username} — FediScrobble</title>
	<link
		rel="canonical"
		href={`${data.publicOrigin}/users/${encodeURIComponent(data.profile.username)}/likes`}
	/>
</svelte:head>

<main class="mx-auto max-w-4xl px-4 pt-6 pb-14 sm:px-6">
	<ProfileSubpageHeader
		profile={data.profile}
		basePath={profileBasePath}
		activeSection="likes"
		heading="Liked tracks"
		subtitle={`${data.totalCount.toLocaleString()} ${data.totalCount === 1 ? 'loved track' : 'loved tracks'} for ${data.profile.handle}`}
		bind:headingEl={likesHeadingEl}
		headingFocusable={true}
	/>

	{#if actionStatus}
		<div
			role={actionStatus.isError ? 'alert' : 'status'}
			class="fs-meta mb-5 rounded-xl border bg-[var(--fs-surface)] px-4 py-2.5 {actionStatus.isError
				? 'border-[var(--fs-danger)]/50 text-[var(--fs-danger)]'
				: 'border-[var(--fs-accent)]/40 text-[var(--fs-accent)]'}"
		>
			{actionStatus.text}
		</div>
	{:else if form && 'error' in form && form.error}
		<div
			role="alert"
			class="fs-meta mb-5 rounded-xl border border-[var(--fs-danger)]/50 bg-[var(--fs-surface)] px-4 py-2.5 text-[var(--fs-danger)]"
		>
			{form.error}
		</div>
	{/if}

	{#if data.items.length === 0}
		<div class="fs-panel fs-body p-6 text-[var(--fs-muted)]">
			No loved tracks yet. Love a track from your Recent spins on the web, or in FediScrobble
			Android, Pano Scrobbler, or Web Scrobbler, and it will appear here.
		</div>
	{:else}
		<ul class="fs-panel divide-y divide-[var(--fs-line)]">
			{#each data.items as item (item.normalizedTrackKey)}
				<li
					class="flex flex-col gap-2.5 px-4 py-3.5 sm:flex-row sm:items-start sm:justify-between sm:gap-4"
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
								{#if item.artistName?.trim() && item.trackName?.trim()}
									<a
										href={trackHref(item.artistName, item.trackName)}
										class="fs-link text-[var(--fs-ink)]"
									>
										{item.trackName}
									</a>
								{:else}
									<span>{item.trackName}</span>
								{/if}
							</p>
							<p class="fs-meta [overflow-wrap:anywhere] text-[var(--fs-muted)]">
								{#if item.artistName?.trim()}
									<a href={artistHref(item.artistName)} class="fs-link-muted">{item.artistName}</a>
								{:else}
									<span>{item.artistName}</span>
								{/if}
								{#if item.albumName?.trim()}
									<span aria-hidden="true"> · </span>
									{#if item.artistName?.trim()}
										<a href={albumHref(item.artistName, item.albumName)} class="fs-link-muted">
											{item.albumName}
										</a>
									{:else}
										<span>{item.albumName}</span>
									{/if}
								{/if}
							</p>
							<!-- eslint-enable svelte/no-navigation-without-resolve -->
						</div>
					</div>

					<div
						class="flex items-center justify-between gap-3 pl-[3.625rem] sm:shrink-0 sm:justify-end sm:pl-0"
					>
						<p class="fs-meta fs-tabular shrink-0 text-[var(--fs-muted)] sm:order-2">
							{formatTimeAgo(item.createdAt)}
						</p>
						{#if data.isOwner}
							<form
								method="POST"
								action={unlikeActionHref}
								class="sm:order-1"
								use:enhance={() => {
									const deletedIndex = data.items.findIndex(
										(entry) => entry.normalizedTrackKey === item.normalizedTrackKey
									);
									unlikingKey = item.normalizedTrackKey;
									actionStatus = null;
									return async ({ result, update }) => {
										let removed = false;
										try {
											await update({ reset: false });
											if (result.type === 'success') {
												const msg = `Removed ${item.trackName} by ${item.artistName} from liked tracks.`;
												actionStatus = { text: msg, isError: false };
												announcePolite(msg);
												removed = true;
											} else if (result.type === 'failure') {
												const msg =
													(result.data as { error?: string } | undefined)?.error ??
													'Could not remove liked track.';
												actionStatus = { text: msg, isError: true };
												announceAssertive(msg);
											}
										} finally {
											unlikingKey = null;
										}

										if (removed) {
											await focusAfterRemoval({
												remainingIds: data.items.map((entry) => entry.normalizedTrackKey),
												deletedIndex,
												registry: unlikeButtonEls,
												fallback: likesHeadingEl
											});
										}
									};
								}}
							>
								<input type="hidden" name="normalizedTrackKey" value={item.normalizedTrackKey} />
								<input type="hidden" name="recordingMsid" value={item.recordingMsid} />
								<button
									use:unlikeButtonEls.register={item.normalizedTrackKey}
									type="submit"
									disabled={unlikingKey === item.normalizedTrackKey}
									aria-label={`Unlike ${item.trackName} by ${item.artistName}`}
									class="fs-btn-ghost shrink-0 !px-2.5 !py-1 !text-xs hover:!border-[var(--fs-danger)]/60 hover:!text-[var(--fs-danger)]"
								>
									{unlikingKey === item.normalizedTrackKey ? 'Removing…' : 'Unlike'}
								</button>
							</form>
						{/if}
					</div>
				</li>
			{/each}
		</ul>

		<PaginationControls
			currentPage={data.page}
			totalPages={data.totalPages}
			prevHref={data.page > 1 ? `${profileBasePath}/likes?page=${data.page - 1}` : null}
			nextHref={data.page < data.totalPages
				? `${profileBasePath}/likes?page=${data.page + 1}`
				: null}
			label="Likes pagination"
			class="mt-6"
		/>
	{/if}
</main>
