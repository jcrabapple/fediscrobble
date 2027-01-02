<script lang="ts">
	import { onMount } from 'svelte';
	import CopyButton from '#lib/components/CopyButton.svelte';
	import FormField from '#lib/components/FormField.svelte';
	import ScrollableCode from '#lib/components/ScrollableCode.svelte';
	import { announceAssertive, announcePolite } from '#lib/announcer.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	let originInput = $state('');
	let handleInput = $state('');
	let tsInput = $state('');
	let previewTheme = $state<'dark' | 'light'>('dark');
	let previewArtwork = $state(true);
	let simulateLivePreview = $state(false);
	let activeSnippet = $state<'vue' | 'preact' | 'react' | 'webcomponent' | 'swift' | 'kotlin'>(
		'vue'
	);

	let loading = $state(false);
	let errorMsg = $state<string | null>(null);
	let errorTarget = $state<'origin' | 'handle' | 'both' | null>(null);
	let originInvalid = $derived(
		Boolean(errorMsg && (errorTarget === 'origin' || errorTarget === 'both'))
	);
	let handleInvalid = $derived(
		Boolean(errorMsg && (errorTarget === 'handle' || errorTarget === 'both'))
	);

	interface EndpointResult<T = unknown> {
		ok: boolean;
		status: number | null;
		durationMs: number;
		jsonText: string;
		data: T | null;
	}

	interface NowPlayingPayload {
		playing?: boolean;
		track?: string | null;
		artist?: string | null;
		album?: string | null;
		cover_url?: string | null;
		started_at?: string | null;
		url?: string;
	}

	interface AtPayload {
		matched?: boolean;
		live?: boolean;
		track?: string | null;
		artist?: string | null;
		album?: string | null;
		cover_url?: string | null;
		listened_at?: string | null;
		delta_seconds?: number | null;
		url?: string;
	}

	let wellKnownResult = $state<EndpointResult | null>(null);
	let nowPlayingResult = $state<EndpointResult<NowPlayingPayload> | null>(null);
	let atResult = $state<EndpointResult<AtPayload> | null>(null);

	let nowPlayingTrack = $derived(nowPlayingResult?.ok ? nowPlayingResult.data : null);
	let atTrack = $derived(atResult?.ok ? atResult.data : null);
	let latestKnownTimestamp = $derived(
		nowPlayingTrack?.started_at || data.samplePlay?.listenedAt || null
	);

	let simulatedTrack = $derived.by<NowPlayingPayload | null>(() => {
		if (!simulateLivePreview) return null;
		if (nowPlayingTrack?.track && nowPlayingTrack?.artist) {
			return {
				playing: true,
				track: nowPlayingTrack.track,
				artist: nowPlayingTrack.artist,
				album: nowPlayingTrack.album ?? null,
				cover_url: nowPlayingTrack.cover_url ?? null,
				url: nowPlayingTrack.url
			};
		}
		if (atTrack?.matched && atTrack.track && atTrack.artist) {
			return {
				playing: true,
				track: atTrack.track,
				artist: atTrack.artist,
				album: atTrack.album ?? null,
				cover_url: atTrack.cover_url ?? null,
				url: atTrack.url
			};
		}
		if (data.samplePlay) {
			return {
				playing: true,
				track: data.samplePlay.track,
				artist: data.samplePlay.artist,
				album: data.samplePlay.album,
				cover_url: data.samplePlay.coverUrl,
				url: data.samplePlay.url
			};
		}
		return {
			playing: true,
			track: 'Digital Bath',
			artist: 'Deftones',
			album: 'White Pony',
			cover_url: null,
			url: `${effectiveOrigin()}/users/${encodeURIComponent(handleInput.trim().replace(/^@/, '') || 'jcrabapple')}`
		};
	});

	let activeProfilePreview = $derived.by(() => {
		if (nowPlayingTrack?.playing && nowPlayingTrack.track && nowPlayingTrack.artist) {
			return { track: nowPlayingTrack, simulated: false };
		}
		if (simulatedTrack?.track && simulatedTrack.artist) {
			return { track: simulatedTrack, simulated: true };
		}
		return null;
	});

	function sanitizeHttpUrl(raw: string | null | undefined, fallback = '#'): string {
		if (!raw || typeof raw !== 'string') return fallback;
		try {
			const parsed = new URL(raw.trim());
			return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : fallback;
		} catch {
			return fallback;
		}
	}

	function normalizeOrigin(raw: string): string | null {
		const trimmed = raw.trim().replace(/\/+$/, '');
		if (!trimmed) return null;
		try {
			const parsed = new URL(trimmed);
			if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
			return parsed.origin;
		} catch {
			return null;
		}
	}

	async function fetchEndpointJson<T>(url: string, timeoutMs = 8000): Promise<EndpointResult<T>> {
		const startedAt = performance.now();
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		try {
			const res = await fetch(url, { signal: controller.signal });
			const durationMs = Math.max(1, Math.round(performance.now() - startedAt));
			const rawText = await res.text();
			let parsed: unknown = null;
			if (rawText.trim()) {
				try {
					parsed = JSON.parse(rawText);
				} catch {
					parsed = {
						error: `HTTP ${res.status} (non-JSON response)`,
						preview: rawText.slice(0, 240)
					};
				}
			} else {
				parsed = res.ok ? {} : { error: `HTTP ${res.status}` };
			}
			return {
				ok: res.ok,
				status: res.status,
				durationMs,
				jsonText: JSON.stringify(parsed, null, 2),
				data: res.ok ? (parsed as T) : null
			};
		} catch (err) {
			const durationMs = Math.max(1, Math.round(performance.now() - startedAt));
			const message =
				err instanceof DOMException && err.name === 'AbortError'
					? `Timed out after ${timeoutMs}ms`
					: err instanceof Error
						? err.message
						: 'Network error';
			return {
				ok: false,
				status: null,
				durationMs,
				jsonText: JSON.stringify({ error: message }, null, 2),
				data: null
			};
		} finally {
			clearTimeout(timer);
		}
	}

	onMount(() => {
		if (!originInput && data.origin) {
			originInput = data.origin;
		}
		if (!handleInput) {
			handleInput = data.samplePlay?.handle || 'jcrabapple';
		}
		if (!tsInput) {
			tsInput = data.samplePlay?.listenedAt || new Date().toISOString();
		}
		void runPlayground({ announce: false });
	});

	const snippetTabs = [
		{ id: 'vue', label: 'Vue & Elk' },
		{ id: 'preact', label: 'Preact & Phanpy' },
		{ id: 'react', label: 'React & Solarium' },
		{ id: 'webcomponent', label: 'Web Component' },
		{ id: 'swift', label: 'Swift (iOS)' },
		{ id: 'kotlin', label: 'Kotlin (Android)' }
	] as const;

	let activeSnippetLabel = $derived(
		snippetTabs.find((tab) => tab.id === activeSnippet)?.label ?? 'Starter'
	);

	function handleSnippetTabKeydown(e: KeyboardEvent, index: number) {
		let nextIndex: number;
		if (e.key === 'ArrowRight') nextIndex = (index + 1) % snippetTabs.length;
		else if (e.key === 'ArrowLeft')
			nextIndex = (index - 1 + snippetTabs.length) % snippetTabs.length;
		else if (e.key === 'Home') nextIndex = 0;
		else if (e.key === 'End') nextIndex = snippetTabs.length - 1;
		else return;

		e.preventDefault();
		const next = snippetTabs[nextIndex];
		activeSnippet = next.id;
		document.getElementById(`sdk-tab-${next.id}`)?.focus();
	}

	function effectiveOrigin(): string {
		return normalizeOrigin(originInput) ?? data.origin.replace(/\/+$/, '');
	}

	async function runPlayground(options: { announce?: boolean } = {}) {
		const shouldAnnounce = options.announce ?? true;
		if (loading) return;
		const normalizedOrigin = normalizeOrigin(originInput);
		const handle = handleInput.trim().replace(/^@/, '');
		if (!normalizedOrigin || !handle) {
			if (!normalizedOrigin && !handle) {
				errorMsg =
					'Enter a valid http(s) FediScrobble origin URL and a listener username to test endpoints.';
				errorTarget = 'both';
				document.getElementById('pg-origin')?.focus();
			} else if (!normalizedOrigin) {
				errorMsg = 'Enter a valid http(s) FediScrobble origin URL (e.g. https://fediscrobble.app).';
				errorTarget = 'origin';
				document.getElementById('pg-origin')?.focus();
			} else {
				errorMsg = 'Enter a listener username to test endpoints.';
				errorTarget = 'handle';
				document.getElementById('pg-handle')?.focus();
			}
			if (shouldAnnounce) announceAssertive(errorMsg);
			return;
		}

		loading = true;
		errorMsg = null;
		errorTarget = null;
		const queryTs = tsInput.trim() || new Date().toISOString();
		try {
			const [wkRes, npRes, atRes] = await Promise.all([
				fetchEndpointJson(`${normalizedOrigin}/.well-known/fediscrobble`),
				fetchEndpointJson<NowPlayingPayload>(
					`${normalizedOrigin}/api/v1/actors/${encodeURIComponent(handle)}/now-playing`
				),
				fetchEndpointJson<AtPayload>(
					`${normalizedOrigin}/api/v1/actors/${encodeURIComponent(handle)}/at?ts=${encodeURIComponent(queryTs)}`
				)
			]);

			wellKnownResult = wkRes;
			nowPlayingResult = npRes;
			atResult = atRes;

			if (shouldAnnounce) {
				const okCount = [wkRes.ok, npRes.ok, atRes.ok].filter(Boolean).length;
				if (okCount === 3) {
					announcePolite('Endpoint test complete. All 3 endpoints succeeded.');
				} else if (okCount === 0) {
					announceAssertive('Endpoint test failed. All 3 endpoints returned errors.');
				} else {
					const failedCount = 3 - okCount;
					announcePolite(
						`Endpoint test complete. ${okCount} of 3 endpoints succeeded, ${failedCount} failed.`
					);
				}
			}
		} finally {
			loading = false;
		}
	}

	function setNowTimestamp() {
		tsInput = new Date().toISOString();
	}

	function setLatestScrobbleTimestamp() {
		if (!latestKnownTimestamp) return;
		tsInput = latestKnownTimestamp;
		void runPlayground();
	}

	let snippetCode = $derived.by(() => {
		const origin = effectiveOrigin();
		const handle = handleInput.trim().replace(/^@/, '') || 'jcrabapple';

		if (activeSnippet === 'webcomponent') {
			return (
				`<script type="module">
  import { registerFediScrobblePillElement } from '${origin}/sdk/fediscrobble-pill.js';
  registerFediScrobblePillElement();
</` +
				`script>

<!-- Post-time pill (pass status.created_at) -->
<fediscrobble-pill
  origin="${origin}"
  handle="${handle}"
  ts="${tsInput}"
></fediscrobble-pill>

<!-- Live Now Playing pill on profile (omit ts) -->
<fediscrobble-pill
  origin="${origin}"
  handle="${handle}"
></fediscrobble-pill>`
			);
		}

		if (activeSnippet === 'vue') {
			return (
				`<script setup lang="ts">
// Copy packages/fediscrobble-pill/index.ts into your app or import from ${origin}/sdk/fediscrobble-pill.js
import { computed, ref, watchEffect } from 'vue';
import {
  FediScrobbleClient,
  discoverFediScrobbleProfile,
  shouldShowPostListeningPill,
  type FediScrobbleUserPreferences,
  type ListeningTrack,
} from './fediscrobble-pill';

const client = new FediScrobbleClient({ timeoutMs: 2500, batchDelayMs: 25 });
const props = defineProps<{
  status: MastodonStatus;
  prefs: FediScrobbleUserPreferences;
}>();
const track = ref<ListeningTrack | null>(null);

const profile = computed(() =>
  shouldShowPostListeningPill(props.status, props.prefs)
    ? discoverFediScrobbleProfile(props.status.account.fields, {
        note: props.status.account.note,
        requireVerified: props.prefs.requireVerified,
      })
    : null
);

watchEffect((onCleanup) => {
  let cancelled = false;
  onCleanup(() => { cancelled = true; });
  const currentProfile = profile.value;
  if (!currentProfile) {
    track.value = null;
    return;
  }
  // Concurrent timeline calls for the same author automatically coalesce into 1 batched POST!
  client.getListeningAt(currentProfile, props.status.created_at).then((result) => {
    if (!cancelled) track.value = result;
  });
});
</` + `script>`
			);
		}

		if (activeSnippet === 'preact') {
			return `// Copy packages/fediscrobble-pill/index.ts into your app or import from ${origin}/sdk/fediscrobble-pill.js
import { useEffect, useMemo, useState } from 'preact/hooks';
import {
  FediScrobbleClient,
  discoverFediScrobbleProfile,
  shouldShowPostListeningPill,
} from './fediscrobble-pill';

const fediScrobble = new FediScrobbleClient({ timeoutMs: 2500, batchDelayMs: 25 });

export function StatusListeningPill({ status, prefs }) {
  const [track, setTrack] = useState(null);

  const profile = useMemo(() => {
    if (!shouldShowPostListeningPill(status, prefs)) return null;
    return discoverFediScrobbleProfile(status.account?.fields, {
      note: status.account?.note,
      requireVerified: prefs.requireVerified,
    });
  }, [status, prefs]);

  useEffect(() => {
    let cancelled = false;
    if (!profile) {
      setTrack(null);
      return;
    }
    fediScrobble.getListeningAt(profile, status.created_at).then((result) => {
      if (!cancelled) setTrack(result);
    });
    return () => { cancelled = true; };
  }, [profile, status.created_at]);

  if (!track) return null;
  return (
    <a href={track.url} target="_blank" rel="noopener noreferrer" class="listening-pill">
      Listening to: {track.artist} — {track.track}
    </a>
  );
}`;
		}

		if (activeSnippet === 'react') {
			return `// Copy packages/fediscrobble-pill/index.ts into your app or import from ${origin}/sdk/fediscrobble-pill.js
import { useEffect, useMemo, useState } from 'react';
import {
  FediScrobbleClient,
  discoverFediScrobbleProfile,
  shouldShowPostListeningPill,
  type FediScrobbleUserPreferences,
  type ListeningTrack,
} from './fediscrobble-pill';

const fediScrobble = new FediScrobbleClient({ timeoutMs: 2500, batchDelayMs: 25 });

export function ListeningPill({
  status,
  prefs,
}: {
  status: MastodonStatus;
  prefs: FediScrobbleUserPreferences;
}) {
  const [track, setTrack] = useState<ListeningTrack | null>(null);

  const profile = useMemo(() => {
    if (!shouldShowPostListeningPill(status, prefs)) return null;
    return discoverFediScrobbleProfile(status.account.fields, {
      note: status.account.note,
      requireVerified: prefs.requireVerified,
    });
  }, [status, prefs]);

  useEffect(() => {
    let cancelled = false;
    if (!profile) {
      setTrack(null);
      return;
    }
    fediScrobble.getListeningAt(profile, status.created_at).then((result) => {
      if (!cancelled) setTrack(result);
    });
    return () => { cancelled = true; };
  }, [profile, status.created_at]);

  if (!track) return null;
  return (
    <a href={track.url} target="_blank" rel="noopener noreferrer">
      Listening to: {track.artist} — {track.track}
    </a>
  );
}`;
		}

		if (activeSnippet === 'swift') {
			return `// Copy docs/examples/FediScrobbleClient.swift from github.com/jcrabapple/fediscrobble
let allowed = FediScrobbleDiscovery.shouldShowPostPill(
    visibility: status.visibility,
    inReplyToID: status.inReplyToId,
    hasQuote: status.quote != nil,
    prefs: userPrefs
)

if allowed,
   let profile = FediScrobbleDiscovery.discover(
       fields: fields,
       bioHTML: status.account.note,
       requireVerified: userPrefs.requireVerified
   ) {
    let batch = await fediScrobbleClient.listeningBatch(
        for: profile,
        timestamps: [status.createdAt]
    )
    let track = batch[status.createdAt] ?? nil
}`;
		}

		return `// Copy docs/examples/FediScrobbleClient.kt from github.com/jcrabapple/fediscrobble
val allowed = FediScrobbleDiscovery.shouldShowPostPill(
    visibility = status.visibility,
    inReplyToId = status.inReplyToId,
    hasQuote = status.quote != null,
    prefs = userPrefs
)

if (allowed) {
    val profile = FediScrobbleDiscovery.discover(
        fields = fields,
        bioHtml = status.account.note,
        requireVerified = userPrefs.requireVerified
    )
    val track = profile?.let {
        fediScrobbleClient.getListeningBatch(it, listOf(status.createdAt))[status.createdAt]
    }
}`;
	});
</script>

<svelte:head>
	<title>Developers · FediScrobble Client SDK &amp; Playground</title>
	<meta
		name="description"
		content="Zero-fork, CORS-enabled live and post-time listening pills for Mastodon, GoToSocial, and Sharkey clients. Test endpoints live and copy starter SDK snippets."
	/>
	<meta property="og:type" content="website" />
	<meta property="og:site_name" content="FediScrobble" />
	<meta property="og:title" content="Developers · FediScrobble Client SDK & Playground" />
	<meta
		property="og:description"
		content="Zero-fork, CORS-enabled live and post-time listening pills for Mastodon, GoToSocial, and Sharkey clients. Test endpoints live and copy starter SDK snippets."
	/>
	<meta property="og:url" content={`${data.publicOrigin}/developers`} />
	<link rel="canonical" href={`${data.publicOrigin}/developers`} />
	<meta property="og:image" content={`${data.publicOrigin}/og-card.png`} />
	<meta property="og:image:width" content="1200" />
	<meta property="og:image:height" content="630" />
	<meta
		property="og:image:alt"
		content="FediScrobble — Federated music scrobbling & live listening club"
	/>
	<meta name="twitter:card" content="summary_large_image" />
	<meta name="twitter:title" content="Developers · FediScrobble Client SDK & Playground" />
	<meta
		name="twitter:description"
		content="Zero-fork, CORS-enabled live and post-time listening pills for Mastodon, GoToSocial, and Sharkey clients."
	/>
	<meta name="twitter:image" content={`${data.publicOrigin}/og-card.png`} />
</svelte:head>

<main class="mx-auto max-w-6xl px-4 pt-4 pb-12 sm:px-6">
	<section class="fs-panel-warm mb-10 p-6 sm:p-8">
		<div class="flex flex-wrap items-start justify-between gap-5">
			<div class="max-w-2xl">
				<h1 class="fs-display">Add listening pills to any Fediverse client</h1>
				<p class="fs-body mt-3 max-w-[62ch] text-[var(--fs-muted)]">
					Zero-fork, CORS-enabled live and post-time listening pills for Mastodon, GoToSocial, and
					Sharkey apps.
				</p>
			</div>

			<div class="flex flex-wrap items-center gap-3">
				<a
					href="https://github.com/jcrabapple/fediscrobble/blob/master/docs/fediverse-client-integration.md"
					target="_blank"
					rel="noopener noreferrer"
					class="fs-btn-ghost"
				>
					Integration guide
				</a>
				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				<a
					href="{data.origin}/sdk/fediscrobble-pill.js"
					target="_blank"
					rel="noopener noreferrer"
					class="fs-btn-primary"
				>
					Hosted ESM SDK
				</a>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			</div>
		</div>
	</section>

	<!-- Interactive Live Tester -->
	<section class="fs-panel mb-10 p-6 sm:p-8">
		<h2 class="fs-h2">Live endpoint &amp; pill tester</h2>
		<p class="fs-body mt-1 text-[var(--fs-muted)]">
			Query any FediScrobble node and listener handle right from your browser using the public CORS
			endpoints. Pre-loaded with a real recent public scrobble so you can inspect a live match
			immediately.
		</p>

		<form
			novalidate
			class="mt-5 grid gap-4 sm:grid-cols-3"
			onsubmit={(e) => {
				e.preventDefault();
				void runPlayground();
			}}
		>
			<FormField
				id="pg-origin"
				label="FediScrobble origin"
				describedBy={originInvalid ? 'playground-error' : undefined}
				invalid={originInvalid}
			>
				{#snippet children({ describedby, invalid })}
					<input
						id="pg-origin"
						type="url"
						required
						bind:value={originInput}
						aria-describedby={describedby}
						aria-invalid={invalid ? 'true' : 'false'}
						class="fs-input w-full"
					/>
				{/snippet}
			</FormField>

			<FormField
				id="pg-handle"
				label="Listener username"
				describedBy={handleInvalid ? 'playground-error' : undefined}
				invalid={handleInvalid}
			>
				{#snippet children({ describedby, invalid })}
					<input
						id="pg-handle"
						type="text"
						required
						bind:value={handleInput}
						aria-describedby={describedby}
						aria-invalid={invalid ? 'true' : 'false'}
						placeholder="jcrabapple"
						class="fs-input w-full"
					/>
				{/snippet}
			</FormField>

			<div>
				<div class="flex flex-wrap items-center justify-between gap-2">
					<label for="pg-ts" class="fs-meta block font-medium text-[var(--fs-muted)]">
						Post timestamp (ISO 8601)
					</label>
					<div class="flex items-center gap-1">
						{#if latestKnownTimestamp}
							<button
								type="button"
								onclick={setLatestScrobbleTimestamp}
								class="fs-meta min-h-8 cursor-pointer px-1.5 py-1 font-medium text-[var(--fs-accent)] hover:underline"
							>
								Latest scrobble
							</button>
							<span class="text-[var(--fs-line)]" aria-hidden="true">·</span>
						{/if}
						<button
							type="button"
							onclick={setNowTimestamp}
							class="fs-meta min-h-8 cursor-pointer px-1.5 py-1 font-medium text-[var(--fs-accent)] hover:underline"
						>
							Now
						</button>
					</div>
				</div>
				<input id="pg-ts" type="text" bind:value={tsInput} class="fs-input mt-1.5 w-full" />
			</div>

			<div class="flex flex-wrap items-center gap-4 pt-1 sm:col-span-3">
				<button type="submit" aria-disabled={loading} aria-busy={loading} class="fs-btn-primary">
					{loading ? 'Testing endpoints...' : 'Test live endpoints'}
				</button>

				<label class="fs-meta flex items-center gap-2 text-[var(--fs-muted)]">
					<span>Preview surface</span>
					<select bind:value={previewTheme} class="fs-input fs-meta py-1.5">
						<option value="dark">Dark client</option>
						<option value="light">Light client</option>
					</select>
				</label>

				<label class="fs-meta flex cursor-pointer items-center gap-2 text-[var(--fs-ink)]">
					<input type="checkbox" bind:checked={previewArtwork} class="accent-[var(--fs-accent)]" />
					Show album art
				</label>

				<label class="fs-meta flex cursor-pointer items-center gap-2 text-[var(--fs-ink)]">
					<input
						type="checkbox"
						bind:checked={simulateLivePreview}
						class="accent-[var(--fs-accent)]"
					/>
					Preview live profile pill
				</label>
			</div>
		</form>

		{#if errorMsg}
			<p id="playground-error" role="alert" class="fs-body mt-4 text-[var(--fs-danger)]">
				{errorMsg}
			</p>
		{/if}

		<!-- Mock Post + Profile Preview -->
		<div
			class="mt-6 rounded-xl border p-5 transition-colors duration-150 {previewTheme === 'dark'
				? 'border-[var(--fs-line)] bg-[#090c11] text-[var(--fs-ink)]'
				: 'border-slate-300 bg-slate-50 text-slate-900 [--fs-focus-ring:#0f766e]'}"
		>
			<div class="grid grid-cols-1 gap-6 md:grid-cols-2">
				<div class="min-w-0">
					<div class="flex flex-wrap items-center gap-2">
						<h3 class="fs-body font-semibold">Profile header (live now playing)</h3>
						{#if activeProfilePreview?.simulated}
							<span
								class="rounded-full border px-2 py-0.5 text-[11px] font-medium {previewTheme ===
								'dark'
									? 'border-[var(--fs-line)] text-[var(--fs-muted)]'
									: 'border-slate-300 text-slate-600'}"
							>
								Simulated preview
							</span>
						{/if}
					</div>
					<p class="fs-meta mt-0.5 opacity-70">@{handleInput.trim().replace(/^@/, '')}</p>
					<div class="mt-3.5">
						{#if activeProfilePreview}
							{@const liveItem = activeProfilePreview.track}
							{@const safeNowUrl = sanitizeHttpUrl(liveItem.url)}
							{@const safeNowCover = sanitizeHttpUrl(liveItem.cover_url, '')}
							<!-- eslint-disable svelte/no-navigation-without-resolve -->
							<a
								href={safeNowUrl}
								target="_blank"
								rel="noopener noreferrer"
								class="fs-meta inline-flex max-w-full items-center gap-2 rounded-full border px-3 py-1 transition-colors duration-150 {previewTheme ===
								'dark'
									? 'border-[var(--fs-accent)]/60 bg-[var(--fs-accent)]/12 text-[var(--fs-ink)] hover:border-[var(--fs-accent)]'
									: 'border-teal-600 bg-teal-50 text-slate-900 hover:border-teal-700'}"
							>
								{#if previewArtwork && safeNowCover}
									<img
										src={safeNowCover}
										alt=""
										referrerpolicy="no-referrer"
										class="h-5 w-5 shrink-0 rounded-full object-cover"
									/>
								{:else}
									<span
										aria-hidden="true"
										class="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] {previewTheme ===
										'dark'
											? 'bg-[var(--fs-accent)]/20 text-[var(--fs-accent)]'
											: 'bg-teal-600/15 text-teal-700'}"
									>
										♫
									</span>
								{/if}
								<span class="truncate">
									<span
										class="font-semibold {previewTheme === 'dark'
											? 'text-[var(--fs-accent)]'
											: 'text-teal-700'}"
									>
										Listening now ·
									</span>
									<strong class="font-semibold">{liveItem.artist}</strong>
									<span class="opacity-65"> · </span>
									<span>{liveItem.track}</span>
								</span>
							</a>
							<!-- eslint-enable svelte/no-navigation-without-resolve -->
						{:else}
							<p class="fs-meta opacity-75">
								{#if nowPlayingResult}
									Not currently playing (pill stays hidden cleanly). Enable
									<strong>Preview live profile pill</strong> above to inspect the live badge style.
								{:else}
									Run the live test above to preview profile data.
								{/if}
							</p>
						{/if}
					</div>
				</div>

				<div
					class="min-w-0 border-t pt-5 md:border-t-0 md:border-l md:pt-0 md:pl-6 {previewTheme ===
					'dark'
						? 'border-[var(--fs-line)]'
						: 'border-slate-200'}"
				>
					<h3 class="fs-body font-semibold">Post card (listening at post time)</h3>
					<p class="fs-body mt-1">Shipping a fresh weekend release.</p>
					<div class="mt-3.5">
						{#if atTrack?.matched && atTrack.track && atTrack.artist}
							{@const safeAtUrl = sanitizeHttpUrl(atTrack.url)}
							{@const safeAtCover = sanitizeHttpUrl(atTrack.cover_url, '')}
							<!-- eslint-disable svelte/no-navigation-without-resolve -->
							<a
								href={safeAtUrl}
								target="_blank"
								rel="noopener noreferrer"
								class="fs-meta inline-flex max-w-full items-center gap-2 rounded-full border px-3 py-1 transition-colors duration-150 {previewTheme ===
								'dark'
									? 'border-[var(--fs-control-border)] bg-[var(--fs-surface)] text-[var(--fs-ink)] hover:border-[var(--fs-accent)]'
									: 'border-slate-500 bg-white text-slate-800 hover:border-teal-600'}"
							>
								{#if previewArtwork && safeAtCover}
									<img
										src={safeAtCover}
										alt=""
										referrerpolicy="no-referrer"
										class="h-4 w-4 shrink-0 rounded-full object-cover"
									/>
								{:else}
									<span
										aria-hidden="true"
										class="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] {previewTheme ===
										'dark'
											? 'bg-[var(--fs-accent)]/20 text-[var(--fs-accent)]'
											: 'bg-teal-600/15 text-teal-700'}"
									>
										♫
									</span>
								{/if}
								<span class="truncate">
									<span class="opacity-75">Listening to: </span>
									<strong class="font-semibold">{atTrack.artist}</strong>
									<span class="opacity-65"> · </span>
									<span>{atTrack.track}</span>
								</span>
							</a>
							<!-- eslint-enable svelte/no-navigation-without-resolve -->
						{:else}
							<p class="fs-meta opacity-75">
								{atResult
									? 'No public or unlisted scrobble within 5 minutes of timestamp (pill stays hidden).'
									: 'Run the live test above to preview post-time matching.'}
							</p>
						{/if}
					</div>
				</div>
			</div>
		</div>

		{#if wellKnownResult || nowPlayingResult || atResult}
			<div class="mt-6 grid grid-cols-1 gap-4 border-t border-[var(--fs-line)] pt-6 lg:grid-cols-3">
				<div class="min-w-0">
					<div class="flex items-center justify-between gap-2">
						<h3 class="fs-meta font-mono font-semibold text-[var(--fs-accent)]">
							/.well-known/fediscrobble
						</h3>
						{#if wellKnownResult}
							<span
								class="fs-meta font-mono text-xs {wellKnownResult.ok
									? 'text-[var(--fs-accent)]'
									: 'text-[var(--fs-danger)]'}"
							>
								{wellKnownResult.status ?? 'ERR'} · {wellKnownResult.durationMs}ms
							</span>
						{/if}
					</div>
					<ScrollableCode
						label="/.well-known/fediscrobble JSON response"
						code={wellKnownResult?.jsonText ?? ''}
						class="mt-2 max-h-56 overflow-auto rounded-lg p-3"
					/>
				</div>
				<div class="min-w-0">
					<div class="flex items-center justify-between gap-2">
						<h3 class="fs-meta font-mono font-semibold text-[var(--fs-accent)]">/now-playing</h3>
						{#if nowPlayingResult}
							<span
								class="fs-meta font-mono text-xs {nowPlayingResult.ok
									? 'text-[var(--fs-accent)]'
									: 'text-[var(--fs-danger)]'}"
							>
								{nowPlayingResult.status ?? 'ERR'} · {nowPlayingResult.durationMs}ms
							</span>
						{/if}
					</div>
					<ScrollableCode
						label="/now-playing JSON response"
						code={nowPlayingResult?.jsonText ?? ''}
						class="mt-2 max-h-56 overflow-auto rounded-lg p-3"
					/>
				</div>
				<div class="min-w-0">
					<div class="flex items-center justify-between gap-2">
						<h3 class="fs-meta font-mono font-semibold text-[var(--fs-accent)]">/at?ts=...</h3>
						{#if atResult}
							<span
								class="fs-meta font-mono text-xs {atResult.ok
									? 'text-[var(--fs-accent)]'
									: 'text-[var(--fs-danger)]'}"
							>
								{atResult.status ?? 'ERR'} · {atResult.durationMs}ms
							</span>
						{/if}
					</div>
					<ScrollableCode
						label="/at JSON response"
						code={atResult?.jsonText ?? ''}
						class="mt-2 max-h-56 overflow-auto rounded-lg p-3"
					/>
				</div>
			</div>
		{/if}
	</section>

	<!-- Starter Snippets -->
	<section class="fs-panel mb-10 overflow-hidden">
		<div class="flex flex-wrap items-center justify-between gap-3 px-6 pt-6 sm:px-8 sm:pt-8">
			<div>
				<h2 class="fs-h2">Starter code for web &amp; mobile clients</h2>
				<p class="fs-body mt-1 text-[var(--fs-muted)]">
					Zero-dependency MIT SDK for web apps, plus single-file Swift and Kotlin clients.
				</p>
			</div>
			<CopyButton
				text={snippetCode}
				label="Copy snippet"
				copiedLabel="Copied snippet!"
				successAnnouncement="Copied code snippet"
			/>
		</div>

		<div role="tablist" aria-label="Client framework snippets" class="fs-tablist mt-4 px-6 sm:px-8">
			{#each snippetTabs as tab, idx (tab.id)}
				<button
					type="button"
					role="tab"
					id={`sdk-tab-${tab.id}`}
					aria-controls="sdk-snippet-panel"
					aria-selected={activeSnippet === tab.id}
					tabindex={activeSnippet === tab.id ? 0 : -1}
					onclick={() => {
						activeSnippet = tab.id;
					}}
					onkeydown={(e) => handleSnippetTabKeydown(e, idx)}
					class="fs-tab"
				>
					{tab.label}
				</button>
			{/each}
		</div>

		<div id="sdk-snippet-panel" role="tabpanel" aria-labelledby={`sdk-tab-${activeSnippet}`}>
			<div class="p-6 sm:p-8">
				<ScrollableCode
					label={`${activeSnippetLabel} starter code`}
					code={snippetCode}
					class="overflow-x-auto rounded-xl p-4 leading-relaxed"
				/>
			</div>
		</div>
	</section>

	<!-- Recommended User Controls -->
	<section class="fs-panel p-6 sm:p-8">
		<h2 class="fs-h2">Recommended user controls &amp; privacy guardrails</h2>
		<p class="fs-body mt-1 max-w-[65ch] text-[var(--fs-muted)]">
			Solarium ships with these preferences so readers control timeline density and external network
			calls:
		</p>
		<dl class="mt-6 grid gap-x-10 gap-y-5 border-t border-[var(--fs-line)] pt-6 sm:grid-cols-2">
			<div>
				<dt class="fs-body font-semibold text-[var(--fs-accent)]">Master switch</dt>
				<dd class="fs-meta mt-1 text-[var(--fs-muted)]">
					Turning pills off guarantees zero external FediScrobble requests anywhere in the client.
				</dd>
			</div>
			<div>
				<dt class="fs-body font-semibold text-[var(--fs-accent)]">
					New posts only (hide replies &amp; quotes)
				</dt>
				<dd class="fs-meta mt-1 text-[var(--fs-muted)]">
					Keeps fast-moving reply threads and quote conversations clean and focused.
				</dd>
			</div>
			<div>
				<dt class="fs-body font-semibold text-[var(--fs-accent)]">
					Separate post &amp; profile toggles
				</dt>
				<dd class="fs-meta mt-1 text-[var(--fs-muted)]">
					Lets people enjoy live profile Now Playing badges even when they want minimal timelines.
				</dd>
			</div>
			<div>
				<dt class="fs-body font-semibold text-[var(--fs-accent)]">
					Following only &amp; verified rel=&quot;me&quot; only
				</dt>
				<dd class="fs-meta mt-1 text-[var(--fs-muted)]">
					Prevents unfamiliar profiles on the Federated timeline from triggering requests to unknown
					domains.
				</dd>
			</div>
			<div>
				<dt class="fs-body font-semibold text-[var(--fs-accent)]">Album artwork toggle</dt>
				<dd class="fs-meta mt-1 text-[var(--fs-muted)]">
					Supports data-saver and strict CSP setups by falling back to a crisp local note icon.
				</dd>
			</div>
			<div>
				<dt class="fs-body font-semibold text-[var(--fs-accent)]">Skip direct messages</dt>
				<dd class="fs-meta mt-1 text-[var(--fs-muted)]">
					Always ignore <code>visibility === &quot;direct&quot;</code> posts and fail silently on network
					timeouts.
				</dd>
			</div>
		</dl>
	</section>
</main>
