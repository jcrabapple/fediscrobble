<script lang="ts">
	import { announceAssertive, announcePolite } from '#lib/announcer.svelte';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import AlbumArt from '#lib/components/AlbumArt.svelte';
	import { albumHref, artistHref, trackHref } from '#lib/entity-urls';
	import {
		formatObsessionRemaining,
		formatObsessionVisibility,
		type ObsessionView
	} from '#lib/obsession';

	interface Props {
		obsession: ObsessionView;
		isOwner?: boolean;
		historyHref?: string | null;
		headingId?: string;
		onedit?: (triggerEl: HTMLButtonElement | null) => void;
		onended?: (ended: ObsessionView) => void | Promise<void>;
	}

	let {
		obsession,
		isOwner = false,
		historyHref = null,
		headingId = 'current-obsession-heading',
		onedit,
		onended
	}: Props = $props();

	let ending = $state(false);
	let endError = $state<string | null>(null);
	$effect(() => {
		void obsession.id;
		endError = null;
	});

	let remainingText = $derived(formatObsessionRemaining(obsession.expires_at));
	let visibilityText = $derived(formatObsessionVisibility(obsession.visibility));

	async function handleEndObsession() {
		if (ending) return;
		ending = true;
		endError = null;
		try {
			const res = await fetch('/api/obsession', { method: 'DELETE' });
			const body = (await res.json().catch(() => ({}))) as { error?: string };
			if (!res.ok) {
				const msg = body.error ?? 'Could not end obsession.';
				endError = msg;
				announceAssertive(msg);
				return;
			}
			announcePolite(`Ended obsession for ${obsession.track} by ${obsession.artist}.`);
			try {
				await onended?.(obsession);
			} catch {
				// Mutation succeeded; ignore refresh callback errors
			}
		} catch {
			const msg = 'Network error while ending obsession.';
			endError = msg;
			announceAssertive(msg);
		} finally {
			ending = false;
		}
	}
</script>

<section aria-labelledby={headingId}>
	<div class="fs-panel flex flex-col justify-between gap-5 p-5 sm:flex-row sm:items-center sm:p-6">
		<div class="flex min-w-0 flex-col items-start gap-4 sm:flex-row sm:items-center sm:gap-5">
			<AlbumArt
				src={obsession.cover_url ?? null}
				alt=""
				seed={`${obsession.artist}:${obsession.album || obsession.track}`}
				sizeClass="h-24 w-24 sm:h-28 sm:w-28"
			/>

			<div class="min-w-0 space-y-1.5">
				<p
					id={headingId}
					class="fs-meta fs-tabular font-semibold tracking-wider text-[var(--fs-gold)] uppercase"
				>
					{remainingText ? `Current obsession · ${remainingText}` : 'Current obsession'}
				</p>

				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				<h2 class="fs-h2 text-[var(--fs-ink)]">
					<a
						href={trackHref(obsession.artist, obsession.track)}
						class="fs-link text-[var(--fs-ink)] hover:text-[var(--fs-accent)]"
					>
						{obsession.track}
					</a>
				</h2>

				<p class="fs-body text-[var(--fs-muted)]">
					<a href={artistHref(obsession.artist)} class="fs-link">
						{obsession.artist}
					</a>
					{#if obsession.album}
						<span aria-hidden="true"> · </span>
						<a href={albumHref(obsession.artist, obsession.album)} class="fs-link">
							{obsession.album}
						</a>
					{/if}
				</p>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->

				{#if obsession.reason}
					<blockquote class="fs-body pt-0.5 text-[var(--fs-muted)] italic">
						“{obsession.reason}”
					</blockquote>
				{/if}

				<div class="fs-meta flex items-center gap-1.5 pt-1 text-[var(--fs-muted)]">
					{#if obsession.visibility === 'followers'}
						<svg
							aria-hidden="true"
							viewBox="0 0 16 16"
							fill="none"
							stroke="currentColor"
							stroke-width="1.5"
							class="h-3.5 w-3.5 shrink-0"
						>
							<rect x="3" y="7" width="10" height="7" rx="1.5" />
							<path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
						</svg>
					{:else if obsession.visibility === 'unlisted'}
						<svg
							aria-hidden="true"
							viewBox="0 0 16 16"
							fill="none"
							stroke="currentColor"
							stroke-width="1.5"
							class="h-3.5 w-3.5 shrink-0"
						>
							<path d="M6.5 9.5 9.5 6.5" />
							<path d="M8.5 4.5 10 3a2.12 2.12 0 1 1 3 3l-1.5 1.5" />
							<path d="M7.5 11.5 6 13a2.12 2.12 0 1 1-3-3l1.5-1.5" />
						</svg>
					{:else}
						<svg
							aria-hidden="true"
							viewBox="0 0 16 16"
							fill="none"
							stroke="currentColor"
							stroke-width="1.5"
							class="h-3.5 w-3.5 shrink-0"
						>
							<circle cx="8" cy="8" r="6" />
							<path d="M2.2 8h11.6M8 2a9 9 0 0 1 0 12M8 2a9 9 0 0 0 0 12" />
						</svg>
					{/if}
					<span>{visibilityText}</span>
				</div>
			</div>
		</div>

		{#if isOwner || historyHref}
			<div
				class="flex shrink-0 flex-row flex-wrap items-center justify-between gap-2.5 border-t border-[var(--fs-line)] pt-3 sm:flex-col sm:items-end sm:justify-center sm:border-t-0 sm:pt-0"
			>
				{#if isOwner}
					{#if onedit}
						<button
							type="button"
							disabled={ending}
							aria-label="Edit current obsession"
							onclick={(e) => onedit(e.currentTarget)}
							class="fs-btn-ghost !px-3.5 !py-1.5 !text-sm"
						>
							Edit
						</button>
					{/if}
					<ActionButton
						type="button"
						pending={ending}
						pendingLabel="Ending…"
						onclick={handleEndObsession}
						class="fs-btn-ghost !px-3.5 !py-1.5 !text-sm text-[var(--fs-danger)] hover:!border-[var(--fs-danger)]/60"
					>
						End obsession
					</ActionButton>
				{/if}

				{#if historyHref}
					<!-- eslint-disable svelte/no-navigation-without-resolve -->
					<a href={historyHref} class="fs-link fs-meta font-semibold">View history</a>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
				{/if}
			</div>
		{/if}
	</div>

	{#if endError}
		<p
			role="alert"
			class="fs-meta mt-2.5 rounded-xl border border-[var(--fs-danger)]/50 bg-[var(--fs-surface)] px-3.5 py-2 text-[var(--fs-danger)]"
		>
			{endError}
		</p>
	{/if}
</section>
