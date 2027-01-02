<script lang="ts">
	import { resolve } from '$app/paths';
	import AlbumArt from '#lib/components/AlbumArt.svelte';
	import {
		albumHref,
		formatRelativeTime,
		formatUtcTimestamp,
		listenPermalinkHref,
		trackHref
	} from '#lib/entity-urls';

	interface RecentPlayActor {
		handle: string;
		username: string | null;
		display_name: string;
	}

	interface RecentPlayItem {
		id: string;
		track: string;
		artist: string;
		album: string;
		cover_url: string | null;
		listened_at: string;
		actor: RecentPlayActor;
	}

	interface Props {
		plays: RecentPlayItem[];
		variant: 'artist' | 'album' | 'track';
		heading?: string;
		emptyMessage?: string;
	}

	let {
		plays,
		variant,
		heading = 'Recent plays',
		emptyMessage = 'No recent plays in this period.'
	}: Props = $props();
</script>

{#snippet actorLink(actor: RecentPlayActor)}
	{#if actor.username}
		<a
			href={resolve('/users/[identifier]', {
				identifier: actor.username
			})}
			class="fs-link"
		>
			{actor.display_name}
		</a>
	{:else}
		<span>{actor.display_name}</span>
	{/if}
{/snippet}

{#snippet playDetails(play: RecentPlayItem)}
	<div class="min-w-0">
		{#if variant === 'track'}
			<p class="fs-body truncate font-semibold text-[var(--fs-ink)]">
				{@render actorLink(play.actor)}
			</p>
			{#if play.album}
				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				<p class="fs-meta truncate text-[var(--fs-muted)]">
					on
					<a href={albumHref(play.artist, play.album)} class="fs-link-muted">
						{play.album}
					</a>
				</p>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			{/if}
		{:else}
			<!-- eslint-disable svelte/no-navigation-without-resolve -->
			<p class="fs-body truncate font-semibold text-[var(--fs-ink)]">
				<a href={trackHref(play.artist, play.track)} class="fs-link text-[var(--fs-ink)]">
					{play.track}
				</a>
			</p>
			<!-- eslint-enable svelte/no-navigation-without-resolve -->
			<p class="fs-meta truncate text-[var(--fs-muted)]">
				{#if variant === 'artist' && play.album}
					<!-- eslint-disable svelte/no-navigation-without-resolve -->
					<a href={albumHref(play.artist, play.album)} class="fs-link-muted">
						{play.album}
					</a>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
					<span> · </span>
				{/if}
				{@render actorLink(play.actor)}
			</p>
		{/if}
	</div>
{/snippet}

<section>
	<h3 class="fs-h2 mb-4">{heading}</h3>
	{#if plays.length === 0}
		<p class="fs-body text-[var(--fs-muted)]">{emptyMessage}</p>
	{:else}
		<ul class="fs-panel divide-y divide-[var(--fs-line)]">
			{#each plays as play (play.id)}
				<li
					class="flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
				>
					{#if variant === 'album'}
						{@render playDetails(play)}
					{:else}
						<div class="flex min-w-0 items-center gap-3.5">
							<AlbumArt
								src={play.cover_url}
								alt=""
								seed={`${play.artist}:${play.album || play.track}`}
								sizeClass="h-11 w-11"
							/>
							{@render playDetails(play)}
						</div>
					{/if}
					<!-- eslint-disable svelte/no-navigation-without-resolve -->
					<a
						href={listenPermalinkHref({
							id: play.id,
							username: play.actor.username,
							actorHandle: play.actor.handle
						})}
						title={formatUtcTimestamp(play.listened_at)}
						class={variant === 'album'
							? 'fs-meta fs-link-muted fs-tabular shrink-0'
							: 'fs-meta fs-link-muted fs-tabular shrink-0 pl-[3.625rem] sm:pl-0'}
					>
						<time datetime={play.listened_at}>
							{formatRelativeTime(play.listened_at)}
						</time>
					</a>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
				</li>
			{/each}
		</ul>
	{/if}
</section>
