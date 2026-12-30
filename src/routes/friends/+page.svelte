<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import AlbumArt from '#lib/components/AlbumArt.svelte';
	import ConfirmDialog from '#lib/components/ConfirmDialog.svelte';
	import FormField from '#lib/components/FormField.svelte';
	import StatusBanner from '#lib/components/StatusBanner.svelte';
	import {
		albumHref,
		artistHref,
		formatUtcTimestamp,
		listenPermalinkHref,
		trackHref
	} from '#lib/entity-urls';
	import { createFocusRegistry, focusAfterRemoval } from '#lib/focus';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
	let followInput = $state('');
	let followLoading = $state(false);
	let followMsg = $state<string | null>(null);
	let followIsError = $state(false);
	let followHasError = $derived(followIsError && Boolean(followMsg?.trim()));

	let relayInput = $state('');
	let relayLoading = $state(false);
	let relayMsg = $state<string | null>(null);
	let relayIsError = $state(false);
	let relayHasError = $derived(relayIsError && Boolean(relayMsg?.trim()));

	let atprotoFriendInput = $state('');
	let atprotoLoading = $state(false);
	let atprotoMsg = $state<string | null>(null);
	let atprotoIsError = $state(false);
	let atprotoHasError = $derived(atprotoIsError && Boolean(atprotoMsg?.trim()));

	let followerMsg = $state<string | null>(null);
	let followerIsError = $state(false);
	let busyFollowAction = $state<{
		id: string;
		kind: 'approve' | 'decline' | 'remove';
	} | null>(null);
	let busyUnfollowId = $state<string | null>(null);
	let busyRelayId = $state<string | null>(null);

	const pendingRequestEls = createFocusRegistry<HTMLButtonElement>();
	const followerRemoveEls = createFocusRegistry<HTMLButtonElement>();
	const unfollowButtonEls = createFocusRegistry<HTMLButtonElement>();
	const relayRemoveEls = createFocusRegistry<HTMLButtonElement>();
	let followersHeadingEl = $state<HTMLHeadingElement | null>(null);
	let followListenerHeadingEl = $state<HTMLHeadingElement | null>(null);
	let relaysHeadingEl = $state<HTMLHeadingElement | null>(null);

	let pendingConfirm = $state<{
		title: string;
		description: string;
		confirmLabel: string;
		action: () => Promise<void>;
	} | null>(null);

	function openConfirm(
		title: string,
		description: string,
		confirmLabel: string,
		action: () => Promise<void>
	) {
		pendingConfirm = { title, description, confirmLabel, action };
	}

	function closeConfirm() {
		pendingConfirm = null;
	}

	async function runPendingConfirm() {
		const current = pendingConfirm;
		pendingConfirm = null;
		if (current) await current.action();
	}

	function formatTimeAgo(dateVal: Date | string): string {
		const date = typeof dateVal === 'string' ? new Date(dateVal) : dateVal;
		const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
		if (diffSec < 60) return 'just now';
		if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
		if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
		return `${Math.floor(diffSec / 86400)}d ago`;
	}

	function extractLocalUsername(uri: string, isLocal: boolean): string | null {
		if (!isLocal) return null;
		const match = uri.match(/\/users\/([^/?#]+)$/);
		return match?.[1] ? decodeURIComponent(match[1]) : null;
	}

	function avatarInitial(displayName: string | null | undefined, handle: string): string {
		const source = (displayName || handle).replace(/^@+/, '').trim();
		return source ? source.slice(0, 1).toUpperCase() : '?';
	}

	async function submitFollow(e: SubmitEvent) {
		e.preventDefault();
		if (!followInput.trim()) return;
		followLoading = true;
		followMsg = null;
		followIsError = false;
		try {
			const res = await fetch('/api/follows', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ target: followInput.trim() })
			});
			const body = (await res.json().catch(() => ({}))) as {
				targetHandle?: string;
				state?: string;
				message?: string;
			};
			if (!res.ok) {
				followIsError = true;
				followMsg = body.message || `Follow failed (${res.status})`;
				return;
			}
			followMsg = `Followed ${body.targetHandle} (${body.state}).`;
			followInput = '';
			await invalidateAll();
		} catch (err) {
			followIsError = true;
			followMsg = err instanceof Error ? err.message : 'Network error';
		} finally {
			followLoading = false;
		}
	}

	async function unfollow(followId: string) {
		busyUnfollowId = followId;
		followMsg = null;
		followIsError = false;
		const deletedIndex = data.feed.following.findIndex((f) => f.followId === followId);
		let removed = false;
		try {
			const res = await fetch('/api/follows', {
				method: 'DELETE',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ followId })
			});
			if (!res.ok) {
				followIsError = true;
				followMsg = `Unfollow failed (${res.status})`;
				return;
			}
			followMsg = 'Unfollowed listener.';
			removed = true;
			await invalidateAll();
		} catch (err) {
			followIsError = true;
			followMsg = err instanceof Error ? err.message : 'Network error';
		} finally {
			busyUnfollowId = null;
		}

		if (removed) {
			await focusAfterRemoval({
				remainingIds: data.feed.following.map((f) => f.followId),
				deletedIndex,
				registry: unfollowButtonEls,
				fallback: followListenerHeadingEl
			});
		} else {
			const btn = unfollowButtonEls.get(followId);
			if (btn?.isConnected) btn.focus();
		}
	}

	async function approveFollower(followId: string) {
		if (busyFollowAction?.id === followId) return;
		busyFollowAction = { id: followId, kind: 'approve' };
		followerMsg = null;
		followerIsError = false;
		const deletedIndex = data.feed.pendingFollowerRequests.findIndex(
			(req) => req.followId === followId
		);
		let removed = false;
		try {
			const res = await fetch('/api/follows/requests', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ followId })
			});
			if (!res.ok) {
				followerIsError = true;
				followerMsg = `Approve failed (${res.status})`;
				return;
			}
			followerMsg = 'Approved follower request.';
			removed = true;
			await invalidateAll();
		} catch (err) {
			followerIsError = true;
			followerMsg = err instanceof Error ? err.message : 'Network error';
		} finally {
			busyFollowAction = null;
		}

		if (removed) {
			await focusAfterRemoval({
				remainingIds: data.feed.pendingFollowerRequests.map((req) => req.followId),
				deletedIndex,
				registry: pendingRequestEls,
				fallback: [followersHeadingEl, followListenerHeadingEl]
			});
		}
	}

	async function rejectOrRemoveFollower(
		followId: string,
		label: string,
		kind: 'decline' | 'remove'
	) {
		if (busyFollowAction?.id === followId) return;
		busyFollowAction = { id: followId, kind };
		followerMsg = null;
		followerIsError = false;
		const deletedIndex =
			kind === 'decline'
				? data.feed.pendingFollowerRequests.findIndex((req) => req.followId === followId)
				: data.feed.followers.findIndex((follower) => follower.followId === followId);
		let removed = false;
		try {
			const res = await fetch('/api/follows/requests', {
				method: 'DELETE',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ followId })
			});
			if (!res.ok) {
				followerIsError = true;
				followerMsg = `Failed to ${label.toLowerCase()} (${res.status})`;
				return;
			}
			followerMsg = `${label} completed.`;
			removed = true;
			await invalidateAll();
		} catch (err) {
			followerIsError = true;
			followerMsg = err instanceof Error ? err.message : 'Network error';
		} finally {
			busyFollowAction = null;
		}

		if (removed) {
			await focusAfterRemoval({
				remainingIds:
					kind === 'decline'
						? data.feed.pendingFollowerRequests.map((req) => req.followId)
						: data.feed.followers.map((follower) => follower.followId),
				deletedIndex,
				registry: kind === 'decline' ? pendingRequestEls : followerRemoveEls,
				fallback: [followersHeadingEl, followListenerHeadingEl]
			});
		} else if (kind === 'remove') {
			const btn = followerRemoveEls.get(followId);
			if (btn?.isConnected) btn.focus();
		}
	}

	async function submitRelay(e: SubmitEvent) {
		e.preventDefault();
		if (!relayInput.trim()) return;
		relayLoading = true;
		relayMsg = null;
		relayIsError = false;
		try {
			const res = await fetch('/api/relays', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ relayUri: relayInput.trim() })
			});
			const body = (await res.json().catch(() => ({}))) as { relayUri?: string; message?: string };
			if (!res.ok) {
				relayIsError = true;
				relayMsg = body.message || `Relay failed (${res.status})`;
				return;
			}
			relayMsg = `Subscribed to ${body.relayUri}.`;
			relayInput = '';
			await invalidateAll();
		} catch (err) {
			relayIsError = true;
			relayMsg = err instanceof Error ? err.message : 'Network error';
		} finally {
			relayLoading = false;
		}
	}

	async function removeRelay(id: string) {
		busyRelayId = id;
		relayMsg = null;
		relayIsError = false;
		const deletedIndex = data.feed.relays.findIndex((r) => r.id === id);
		let removed = false;
		try {
			const res = await fetch('/api/relays', {
				method: 'DELETE',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ id })
			});
			if (!res.ok) {
				relayIsError = true;
				relayMsg = `Remove relay failed (${res.status})`;
				return;
			}
			relayMsg = 'Unsubscribed from relay.';
			removed = true;
			await invalidateAll();
		} catch (err) {
			relayIsError = true;
			relayMsg = err instanceof Error ? err.message : 'Network error';
		} finally {
			busyRelayId = null;
		}

		if (removed) {
			await focusAfterRemoval({
				remainingIds: data.feed.relays.map((r) => r.id),
				deletedIndex,
				registry: relayRemoveEls,
				fallback: relaysHeadingEl
			});
		} else {
			const btn = relayRemoveEls.get(id);
			if (btn?.isConnected) btn.focus();
		}
	}

	async function pullAtProtoFriend(e: SubmitEvent) {
		e.preventDefault();
		if (!atprotoFriendInput.trim()) return;
		atprotoLoading = true;
		atprotoMsg = null;
		atprotoIsError = false;
		try {
			const res = await fetch('/api/mirrors/atproto/sync', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ friendHandle: atprotoFriendInput.trim() })
			});
			const body = (await res.json().catch(() => ({}))) as {
				friendHandle?: string;
				imported?: number;
				message?: string;
			};
			if (!res.ok) {
				atprotoIsError = true;
				atprotoMsg = body.message || `Bluesky / teal.fm sync failed (${res.status})`;
				return;
			}
			atprotoMsg = `Pulled ${body.imported ?? 0} plays from ${body.friendHandle} into your room.`;
			atprotoFriendInput = '';
			await invalidateAll();
		} catch (err) {
			atprotoIsError = true;
			atprotoMsg = err instanceof Error ? err.message : 'Network error';
		} finally {
			atprotoLoading = false;
		}
	}
</script>

<svelte:head>
	<title>Listening room · FediScrobble</title>
</svelte:head>

<main class="mx-auto max-w-6xl px-4 pt-4 pb-12 sm:px-6">
	<section class="fs-panel-warm p-6 sm:p-8">
		<div class="flex flex-wrap items-baseline justify-between gap-3">
			<div>
				<h1 class="fs-display">Listening room</h1>
				<p class="fs-body mt-2 text-[var(--fs-muted)]">
					Everyone in your circle who has a record on the turntable right now.
				</p>
			</div>
			<p class="fs-body fs-tabular font-semibold text-[var(--fs-accent)]">
				{data.feed.listeningRoom.length} spinning now
			</p>
		</div>

		{#if data.feed.listeningRoom.length === 0}
			<p class="fs-body mt-6 border-t border-[var(--fs-line)] pt-5 text-[var(--fs-muted)]">
				Quiet in the room right this moment. Recent spins from everyone you follow appear below.
			</p>
		{:else}
			<div
				class="mt-6 grid grid-cols-1 gap-5 border-t border-[var(--fs-line)] pt-6 sm:grid-cols-2 lg:grid-cols-3"
			>
				{#each data.feed.listeningRoom as item (item.actorId)}
					{@const localUser = extractLocalUsername(item.uri, item.isLocal)}
					<div class="flex min-w-0 items-center gap-4">
						<AlbumArt
							src={item.coverUrl}
							alt=""
							seed={`${item.artistName}:${item.albumName || item.trackName}`}
							sizeClass="h-14 w-14"
							spinning={true}
						/>
						<div class="min-w-0">
							<div class="flex items-center gap-1.5">
								<span class="inline-flex items-end gap-0.5" aria-hidden="true">
									<span class="fs-eq-bar"></span>
									<span class="fs-eq-bar"></span>
									<span class="fs-eq-bar"></span>
								</span>
								<p class="fs-body truncate font-semibold text-[var(--fs-ink)]">
									<!-- eslint-disable svelte/no-navigation-without-resolve -->
									<a
										href={trackHref(item.artistName, item.trackName)}
										class="fs-link text-[var(--fs-ink)]"
									>
										{item.trackName}
									</a>
									<!-- eslint-enable svelte/no-navigation-without-resolve -->
								</p>
							</div>
							<!-- eslint-disable svelte/no-navigation-without-resolve -->
							<p class="fs-meta truncate text-[var(--fs-muted)]">
								<a href={artistHref(item.artistName)} class="fs-link-muted">{item.artistName}</a>
							</p>
							<!-- eslint-enable svelte/no-navigation-without-resolve -->
							{#if localUser}
								<a
									href={resolve('/users/[identifier]', { identifier: localUser })}
									class="fs-meta fs-link inline-block max-w-full truncate"
								>
									{item.displayName || item.handle}
								</a>
							{:else}
								<p class="fs-meta truncate text-[var(--fs-accent)]">
									{item.displayName || item.handle}
								</p>
							{/if}
						</div>
					</div>
				{/each}
			</div>
		{/if}
	</section>

	<div class="mt-10 grid grid-cols-1 gap-8 lg:grid-cols-12 lg:gap-10">
		<section class="min-w-0 lg:col-span-7">
			<div class="mb-4 flex items-baseline justify-between gap-3">
				<h2 class="fs-h2">Recent spins from friends</h2>
				{#if data.feed.recentPlays.length > 0}
					<span class="fs-meta fs-tabular text-[var(--fs-muted)]">
						{data.feed.recentPlays.length}
						{data.feed.recentPlays.length === 1 ? 'spin' : 'spins'}
					</span>
				{/if}
			</div>
			{#if data.feed.recentPlays.length === 0}
				<div class="fs-panel p-6 sm:p-7">
					<div class="flex items-start gap-3.5">
						<div
							aria-hidden="true"
							class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--fs-line)] bg-[var(--fs-surface-raised)] text-[var(--fs-accent)]"
						>
							<svg
								class="h-5 w-5"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="1.75"
								stroke-linecap="round"
								stroke-linejoin="round"
							>
								<circle cx="12" cy="12" r="9" />
								<circle cx="12" cy="12" r="2.5" />
								<path d="M12 6.5a5.5 5.5 0 0 1 5.5 5.5" />
							</svg>
						</div>
						<div class="min-w-0 flex-1">
							<p class="fs-body font-semibold text-[var(--fs-ink)]">
								{data.feed.following.length === 0
									? 'Your room feed is empty'
									: 'No recent spins from friends yet'}
							</p>
							<p class="fs-meta mt-1 max-w-[52ch] [text-wrap:pretty] text-[var(--fs-muted)]">
								{#if data.feed.following.length === 0}
									Follow listeners on this node or other federated music servers to fill your room
									feed.
								{:else}
									When the {data.feed.following.length === 1
										? 'listener'
										: `${data.feed.following.length} listeners`} you follow play tracks, their spins will
									show up here.
								{/if}
							</p>
							<div class="mt-4 flex flex-wrap items-center gap-2.5">
								<a
									href="#follow-listener"
									class={data.feed.following.length === 0
										? 'fs-btn-primary min-h-9 px-3.5 py-2 text-[0.8125rem] leading-[1.4]'
										: 'fs-btn-ghost min-h-9'}
								>
									Follow a listener
								</a>
								<a href={resolve('/')} class="fs-btn-ghost min-h-9">Browse club</a>
							</div>
						</div>
					</div>
				</div>
			{:else}
				<ul class="fs-panel divide-y divide-[var(--fs-line)]">
					{#each data.feed.recentPlays as play (play.id)}
						{@const localUser = extractLocalUsername(play.actorUri, play.isLocal)}
						<li class="flex items-start gap-3.5 px-4 py-3.5">
							<AlbumArt
								src={play.coverUrl}
								alt=""
								seed={`${play.artistName}:${play.albumName || play.trackName}`}
								sizeClass="h-11 w-11"
							/>
							<div class="min-w-0 flex-1">
								<!-- eslint-disable svelte/no-navigation-without-resolve -->
								<p class="fs-body font-semibold [overflow-wrap:anywhere] text-[var(--fs-ink)]">
									<a
										href={trackHref(play.artistName, play.trackName)}
										class="fs-link text-[var(--fs-ink)]"
									>
										{play.trackName}
									</a>
								</p>
								<p class="fs-meta [overflow-wrap:anywhere] text-[var(--fs-muted)]">
									<a href={artistHref(play.artistName)} class="fs-link-muted">
										{play.artistName}
									</a>
									{#if play.albumName}
										<span aria-hidden="true"> · </span>
										<a href={albumHref(play.artistName, play.albumName)} class="fs-link-muted">
											{play.albumName}
										</a>
									{/if}
								</p>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
								<div class="mt-0.5 flex items-baseline justify-between gap-x-3">
									<p class="fs-meta min-w-0 truncate">
										{#if localUser}
											<a
												href={resolve('/users/[identifier]', { identifier: localUser })}
												class="fs-link"
											>
												{play.actorDisplayName || play.actorHandle}
											</a>
										{:else}
											<span class="text-[var(--fs-accent)]">
												{play.actorDisplayName || play.actorHandle}
											</span>
										{/if}
										{#if play.visibility !== 'public'}
											<span class="text-[var(--fs-muted)]"> · {play.visibility}</span>
										{/if}
									</p>
									<!-- eslint-disable svelte/no-navigation-without-resolve -->
									<a
										href={listenPermalinkHref({
											id: play.id,
											username: play.actorUsername ?? localUser,
											actorHandle: play.actorHandle,
											actorUri: play.actorUri,
											isLocal: play.isLocal,
											atprotoUri: play.atprotoUri
										})}
										title={formatUtcTimestamp(play.listenedAt)}
										class="fs-meta fs-link-muted fs-tabular shrink-0"
									>
										<time datetime={formatUtcTimestamp(play.listenedAt)}>
											{formatTimeAgo(play.listenedAt)}
										</time>
									</a>
									<!-- eslint-enable svelte/no-navigation-without-resolve -->
								</div>
							</div>
						</li>
					{/each}
				</ul>
			{/if}
		</section>

		<aside class="min-w-0 space-y-6 lg:col-span-5 lg:space-y-8">
			{#if data.feed.pendingFollowerRequests.length > 0 || data.feed.followers.length > 0}
				{@const pendingCount = data.feed.pendingFollowerRequests.length}
				{@const followerCount = data.feed.followers.length}
				<section class="fs-panel p-5">
					<div class="flex flex-wrap items-center justify-between gap-2">
						<h2 bind:this={followersHeadingEl} tabindex="-1" class="fs-h2">
							{pendingCount > 0 ? 'Followers & requests' : 'Followers'}
						</h2>
						<div class="flex items-center gap-1.5">
							{#if pendingCount > 0}
								<span
									class="fs-tabular inline-flex items-center rounded-full border border-[var(--fs-warm)]/35 bg-[var(--fs-warm)]/12 px-2.5 py-0.5 text-xs font-semibold text-[var(--fs-warm)]"
								>
									{pendingCount} pending
								</span>
							{/if}
							{#if followerCount > 0}
								<span
									class="fs-tabular inline-flex items-center rounded-full border border-[var(--fs-line)] bg-[var(--fs-surface-raised)] px-2.5 py-0.5 text-xs font-medium text-[var(--fs-muted)]"
								>
									{followerCount}
								</span>
							{/if}
						</div>
					</div>
					<p class="fs-meta mt-1 [text-wrap:pretty] text-[var(--fs-muted)]">
						{pendingCount > 0
							? 'Approve or decline pending requests to control who sees your followers-only spins.'
							: 'Listeners following your spins across the fediverse.'}
					</p>
					<StatusBanner
						message={followerMsg}
						tone={followerIsError ? 'error' : 'success'}
						class="mt-2.5"
					/>

					{#if pendingCount > 0}
						{#if followerCount > 0}
							<p class="fs-meta mt-4 font-medium text-[var(--fs-warm)]">Pending requests</p>
						{/if}
						<ul
							class="{followerCount > 0
								? 'mt-2'
								: 'mt-4'} divide-y divide-[var(--fs-line)] border-t border-[var(--fs-line)]"
						>
							{#each data.feed.pendingFollowerRequests as req (req.followId)}
								{@const localReq = extractLocalUsername(req.uri, req.isLocal)}
								<li class="flex items-center justify-between gap-3 py-3 last:pb-0">
									<div class="flex min-w-0 items-center gap-3">
										{#if req.avatarUrl}
											<img
												src={req.avatarUrl}
												alt=""
												loading="lazy"
												class="h-9 w-9 shrink-0 rounded-full object-cover ring-1 ring-[var(--fs-warm)]/35"
											/>
										{:else}
											<div
												aria-hidden="true"
												class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--fs-warm)]/15 text-xs font-semibold text-[var(--fs-warm)] ring-1 ring-[var(--fs-warm)]/30"
											>
												{avatarInitial(req.displayName, req.handle)}
											</div>
										{/if}
										<div class="min-w-0">
											{#if localReq}
												<a
													href={resolve('/users/[identifier]', { identifier: localReq })}
													class="fs-body fs-link block truncate"
												>
													{req.displayName || req.handle}
												</a>
											{:else}
												<p class="fs-body truncate font-medium text-[var(--fs-ink)]">
													{req.displayName || req.handle}
												</p>
											{/if}
											<p class="fs-meta truncate text-[var(--fs-muted)]">{req.handle}</p>
										</div>
									</div>
									<div class="flex shrink-0 items-center gap-1.5">
										<ActionButton
											{@attach pendingRequestEls.attach(req.followId)}
											type="button"
											pending={busyFollowAction?.id === req.followId &&
												busyFollowAction.kind === 'approve'}
											pendingLabel="Approving…"
											disabled={busyFollowAction?.id === req.followId}
											onclick={() => approveFollower(req.followId)}
											class="fs-btn-primary min-h-8 px-2.5 py-1 text-xs"
										>
											Approve
										</ActionButton>
										<ActionButton
											type="button"
											pending={busyFollowAction?.id === req.followId &&
												busyFollowAction.kind === 'decline'}
											pendingLabel="Declining…"
											disabled={busyFollowAction?.id === req.followId}
											onclick={() => rejectOrRemoveFollower(req.followId, 'Decline', 'decline')}
											class="fs-btn-danger-ghost shrink-0"
										>
											Decline
										</ActionButton>
									</div>
								</li>
							{/each}
						</ul>
					{/if}

					{#if followerCount > 0}
						{#if pendingCount > 0}
							<p class="fs-meta mt-4 font-medium text-[var(--fs-muted)]">Accepted followers</p>
						{/if}
						<ul
							class="{pendingCount > 0
								? 'mt-2'
								: 'mt-4'} divide-y divide-[var(--fs-line)] border-t border-[var(--fs-line)]"
						>
							{#each data.feed.followers as follower (follower.followId)}
								{@const localFollower = extractLocalUsername(follower.uri, follower.isLocal)}
								<li class="flex items-center justify-between gap-3 py-3 last:pb-0">
									<div class="flex min-w-0 items-center gap-3">
										{#if follower.avatarUrl}
											<img
												src={follower.avatarUrl}
												alt=""
												loading="lazy"
												class="h-9 w-9 shrink-0 rounded-full object-cover ring-1 ring-[var(--fs-line)]"
											/>
										{:else}
											<div
												aria-hidden="true"
												class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--fs-accent)]/15 text-xs font-semibold text-[var(--fs-accent)] ring-1 ring-[var(--fs-accent)]/25"
											>
												{avatarInitial(follower.displayName, follower.handle)}
											</div>
										{/if}
										<div class="min-w-0">
											{#if localFollower}
												<a
													href={resolve('/users/[identifier]', { identifier: localFollower })}
													class="fs-body fs-link block truncate"
												>
													{follower.displayName || follower.handle}
												</a>
											{:else}
												<p class="fs-body truncate font-medium text-[var(--fs-ink)]">
													{follower.displayName || follower.handle}
												</p>
											{/if}
											<p class="fs-meta truncate text-[var(--fs-muted)]">{follower.handle}</p>
										</div>
									</div>
									<ActionButton
										{@attach followerRemoveEls.attach(follower.followId)}
										type="button"
										pending={busyFollowAction?.id === follower.followId &&
											busyFollowAction.kind === 'remove'}
										pendingLabel="Removing…"
										disabled={busyFollowAction?.id === follower.followId}
										onclick={() =>
											openConfirm(
												`Remove ${follower.displayName || follower.handle}?`,
												'They will lose access to your followers-only scrobbles and likes.',
												'Remove follower',
												() => rejectOrRemoveFollower(follower.followId, 'Remove follower', 'remove')
											)}
										class="fs-btn-danger-ghost shrink-0"
									>
										Remove
									</ActionButton>
								</li>
							{/each}
						</ul>
					{/if}
				</section>
			{/if}

			<section id="follow-listener" class="fs-panel scroll-mt-24 p-5">
				<h2 bind:this={followListenerHeadingEl} tabindex="-1" class="fs-h2">Follow a listener</h2>
				<p class="fs-meta mt-1 [text-wrap:pretty] text-[var(--fs-muted)]">
					Enter a local username or federated handle such as <code>@alice@scrobble.example</code>.
				</p>
				<form onsubmit={submitFollow} class="mt-4 flex flex-col gap-2.5 sm:flex-row sm:items-end">
					<FormField
						id="follow-handle-input"
						label="Listener username or federated handle"
						describedBy={followHasError ? 'follow-handle-status' : undefined}
						invalid={followHasError}
						class="flex-1"
					>
						{#snippet children({ describedby, invalid })}
							<input
								id="follow-handle-input"
								type="text"
								bind:value={followInput}
								aria-describedby={describedby}
								aria-invalid={invalid}
								placeholder="@friend@scrobble.example"
								class="fs-input w-full"
							/>
						{/snippet}
					</FormField>
					<ActionButton
						type="submit"
						pending={followLoading}
						pendingLabel="Following…"
						class="fs-btn-primary shrink-0"
					>
						Follow
					</ActionButton>
				</form>
				<StatusBanner
					id="follow-handle-status"
					message={followMsg}
					tone={followIsError ? 'error' : 'success'}
					class="mt-2.5"
				/>

				{#if data.feed.following.length > 0}
					<ul class="mt-5 divide-y divide-[var(--fs-line)] border-t border-[var(--fs-line)]">
						{#each data.feed.following as f (f.followId)}
							{@const localUser = extractLocalUsername(f.uri, f.isLocal)}
							<li class="flex items-center justify-between gap-3 py-3 last:pb-0">
								<div class="flex min-w-0 items-center gap-3">
									{#if f.avatarUrl}
										<img
											src={f.avatarUrl}
											alt=""
											loading="lazy"
											class="h-9 w-9 shrink-0 rounded-full object-cover ring-1 ring-[var(--fs-line)]"
										/>
									{:else}
										<div
											aria-hidden="true"
											class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--fs-accent)]/15 text-xs font-semibold text-[var(--fs-accent)] ring-1 ring-[var(--fs-accent)]/25"
										>
											{avatarInitial(f.displayName, f.handle)}
										</div>
									{/if}
									<div class="min-w-0">
										{#if localUser}
											<a
												href={resolve('/users/[identifier]', { identifier: localUser })}
												class="fs-body fs-link block truncate"
											>
												{f.displayName || f.handle}
											</a>
										{:else}
											<p class="fs-body truncate font-medium text-[var(--fs-ink)]">
												{f.displayName || f.handle}
											</p>
										{/if}
										<p class="fs-meta truncate text-[var(--fs-muted)]">
											{f.handle}
											{#if f.state !== 'accepted'}
												<span> · {f.state}</span>
											{/if}
										</p>
									</div>
								</div>
								<ActionButton
									{@attach unfollowButtonEls.attach(f.followId)}
									type="button"
									pending={busyUnfollowId === f.followId}
									pendingLabel="Unfollowing…"
									onclick={() =>
										openConfirm(
											`Unfollow ${f.displayName || f.handle}?`,
											'Their spins will stop appearing in your listening room.',
											'Unfollow',
											() => unfollow(f.followId)
										)}
									class="fs-btn-danger-ghost shrink-0"
								>
									Unfollow
								</ActionButton>
							</li>
						{/each}
					</ul>
				{/if}
			</section>

			<section class="fs-panel p-5">
				<h2 class="fs-h2">Follow a Bluesky or teal.fm friend</h2>
				<p class="fs-meta mt-1 text-[var(--fs-muted)]">
					Pull public plays from any Bluesky or teal.fm account straight into your listening room.
				</p>
				<form
					onsubmit={pullAtProtoFriend}
					class="mt-4 flex flex-col gap-2.5 sm:flex-row sm:items-end"
				>
					<FormField
						id="atproto-friend-input"
						label="Bluesky or teal.fm handle"
						describedBy={atprotoHasError ? 'atproto-friend-status' : undefined}
						invalid={atprotoHasError}
						class="flex-1"
					>
						{#snippet children({ describedby, invalid })}
							<input
								id="atproto-friend-input"
								type="text"
								bind:value={atprotoFriendInput}
								aria-describedby={describedby}
								aria-invalid={invalid}
								placeholder="alice.bsky.social"
								class="fs-input w-full"
							/>
						{/snippet}
					</FormField>
					<ActionButton
						type="submit"
						pending={atprotoLoading}
						pendingLabel="Pulling…"
						class="fs-btn-ghost shrink-0"
					>
						Pull plays
					</ActionButton>
				</form>
				<StatusBanner
					id="atproto-friend-status"
					message={atprotoMsg}
					tone={atprotoIsError ? 'error' : 'success'}
					class="mt-2.5"
				/>
			</section>

			{#if data.user.isAdmin}
				<section class="fs-panel p-5">
					<h2 bind:this={relaysHeadingEl} tabindex="-1" class="fs-h2">Music relays</h2>
					<p class="fs-meta mt-1 text-[var(--fs-muted)]">
						Subscribe this server to a Music Relay to bring public listens from other servers into
						the club feed and weekly charts.
					</p>
					<form onsubmit={submitRelay} class="mt-4 flex flex-col gap-2.5 sm:flex-row sm:items-end">
						<FormField
							id="relay-url-input"
							label="Music relay URL"
							describedBy={relayHasError ? 'relay-url-status' : undefined}
							invalid={relayHasError}
							class="flex-1"
						>
							{#snippet children({ describedby, invalid })}
								<input
									id="relay-url-input"
									type="url"
									bind:value={relayInput}
									aria-describedby={describedby}
									aria-invalid={invalid}
									placeholder="https://relay.example/actor"
									class="fs-input w-full"
								/>
							{/snippet}
						</FormField>
						<ActionButton
							type="submit"
							pending={relayLoading}
							pendingLabel="Subscribing…"
							class="fs-btn-ghost shrink-0"
						>
							Subscribe
						</ActionButton>
					</form>
					<StatusBanner
						id="relay-url-status"
						message={relayMsg}
						tone={relayIsError ? 'error' : 'success'}
						class="mt-2.5"
					/>

					{#if data.feed.relays.length > 0}
						<ul class="mt-4 divide-y divide-[var(--fs-line)] border-t border-[var(--fs-line)]">
							{#each data.feed.relays as r (r.id)}
								<li class="fs-meta flex items-center justify-between gap-2 py-3 last:pb-0">
									<span class="truncate text-[var(--fs-ink)]">{r.relayUri}</span>
									<ActionButton
										{@attach relayRemoveEls.attach(r.id)}
										type="button"
										pending={busyRelayId === r.id}
										pendingLabel="Removing…"
										onclick={() =>
											openConfirm(
												'Unsubscribe from relay?',
												`Stop receiving federated plays from ${r.relayUri}.`,
												'Unsubscribe',
												() => removeRelay(r.id)
											)}
										class="fs-btn-danger-ghost shrink-0"
									>
										Remove
									</ActionButton>
								</li>
							{/each}
						</ul>
					{/if}
				</section>
			{/if}
		</aside>
	</div>
</main>

<ConfirmDialog
	open={pendingConfirm !== null}
	title={pendingConfirm?.title ?? ''}
	body={pendingConfirm?.description ?? ''}
	confirmLabel={pendingConfirm?.confirmLabel ?? 'Confirm'}
	titleId="friends-confirm-title"
	restoreFocusOnConfirm={false}
	oncancel={closeConfirm}
	onconfirm={runPendingConfirm}
/>
