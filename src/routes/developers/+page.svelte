<script lang="ts">
	import { resolve } from '$app/paths';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	let originInput = $state('');
	let handleInput = $state('jcrabapple');
	let tsInput = $state(new Date().toISOString());
	let previewTheme = $state<'dark' | 'light'>('dark');
	let previewArtwork = $state(true);
	let activeSnippet = $state<'webcomponent' | 'react' | 'vue' | 'swift' | 'kotlin'>('react');
	let copied = $state(false);

	let loading = $state(false);
	let errorMsg = $state<string | null>(null);
	let wellKnownJson = $state<string | null>(null);
	let nowPlayingJson = $state<string | null>(null);
	let atJson = $state<string | null>(null);
	interface NowPlayingPayload {
		playing?: boolean;
		track?: string | null;
		artist?: string | null;
		album?: string | null;
		cover_url?: string | null;
		url?: string;
	}

	interface AtPayload {
		matched?: boolean;
		live?: boolean;
		track?: string | null;
		artist?: string | null;
		album?: string | null;
		cover_url?: string | null;
		url?: string;
	}

	let nowPlayingTrack = $state<NowPlayingPayload | null>(null);
	let atTrack = $state<AtPayload | null>(null);

	$effect(() => {
		if (!originInput && data.origin) {
			originInput = data.origin;
		}
	});

	function effectiveOrigin(): string {
		return (originInput.trim() || data.origin).replace(/\/+$/, '');
	}

	async function runPlayground() {
		const origin = effectiveOrigin();
		const handle = handleInput.trim().replace(/^@/, '');
		if (!origin || !handle) return;

		loading = true;
		errorMsg = null;
		try {
			const [wkRes, npRes, atRes] = await Promise.all([
				fetch(`${origin}/.well-known/fediscrobble`),
				fetch(`${origin}/api/v1/actors/${encodeURIComponent(handle)}/now-playing`),
				fetch(
					`${origin}/api/v1/actors/${encodeURIComponent(handle)}/at?ts=${encodeURIComponent(tsInput.trim() || new Date().toISOString())}`
				)
			]);

			const wkBody = wkRes.ok
				? ((await wkRes.json()) as unknown)
				: { error: `HTTP ${wkRes.status}` };
			const npBody = npRes.ok
				? ((await npRes.json()) as NowPlayingPayload)
				: ({ error: `HTTP ${npRes.status}` } as unknown);
			const atBody = atRes.ok
				? ((await atRes.json()) as AtPayload)
				: ({ error: `HTTP ${atRes.status}` } as unknown);

			wellKnownJson = JSON.stringify(wkBody, null, 2);
			nowPlayingJson = JSON.stringify(npBody, null, 2);
			atJson = JSON.stringify(atBody, null, 2);
			nowPlayingTrack = npRes.ok ? (npBody as NowPlayingPayload) : null;
			atTrack = atRes.ok ? (atBody as AtPayload) : null;
		} catch (err) {
			errorMsg = err instanceof Error ? err.message : 'Request failed';
		} finally {
			loading = false;
		}
	}

	function setNowTimestamp() {
		tsInput = new Date().toISOString();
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

		if (activeSnippet === 'react') {
			return `import {
  FediScrobbleClient,
  discoverFediScrobbleProfile,
  shouldShowPostListeningPill,
} from 'fediscrobble-pill';

const fediScrobble = new FediScrobbleClient({ timeoutMs: 2500, batchDelayMs: 25 });

// Inside your StatusCard component:
if (!shouldShowPostListeningPill(status, userPrefs)) return null;

const profile = discoverFediScrobbleProfile(status.account.fields, {
  note: status.account.note,
  requireVerified: userPrefs.requireVerified,
});

if (profile) {
  const track = await fediScrobble.getListeningAt(profile, status.created_at);
  // Concurrent timeline calls automatically coalesce into 1 batched POST!
}`;
		}

		if (activeSnippet === 'vue') {
			return (
				`<script setup lang="ts">
import { computed, ref, watchEffect } from 'vue';
import {
  FediScrobbleClient,
  discoverFediScrobbleProfile,
  shouldShowPostListeningPill,
  type ListeningTrack,
} from 'fediscrobble-pill';

const client = new FediScrobbleClient();
const props = defineProps<{ status: MastodonStatus; prefs: FediScrobblePrefs }>();
const track = ref<ListeningTrack | null>(null);

const profile = computed(() =>
  shouldShowPostListeningPill(props.status, props.prefs)
    ? discoverFediScrobbleProfile(props.status.account.fields, {
        note: props.status.account.note,
        requireVerified: props.prefs.requireVerified,
      })
    : null
);

watchEffect(async () => {
  track.value = profile.value
    ? await client.getListeningAt(profile.value, props.status.created_at)
    : null;
});
</` + `script>`
			);
		}

		if (activeSnippet === 'swift') {
			return `// Copy docs/examples/FediScrobbleClient.swift from github.com/jcrabapple/fediscrobbler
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

		return `// Copy docs/examples/FediScrobbleClient.kt from github.com/jcrabapple/fediscrobbler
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

	async function copySnippet() {
		try {
			await navigator.clipboard.writeText(snippetCode);
			copied = true;
			setTimeout(() => {
				copied = false;
			}, 1800);
		} catch {
			copied = false;
		}
	}
</script>

<svelte:head>
	<title>Developers — FediScrobble Client Integration Playground</title>
</svelte:head>

<main class="mx-auto max-w-5xl px-6 py-10 text-zinc-100">
	<header
		class="mb-8 flex flex-wrap items-center justify-between gap-4 border-b border-zinc-800 pb-6"
	>
		<div>
			<a href={resolve('/')} class="text-xs font-medium text-teal-400 hover:underline">
				&larr; FediScrobble Home
			</a>
			<h1 class="mt-1 text-2xl font-semibold tracking-tight text-zinc-100">
				Fediverse Client Developer Playground
			</h1>
			<p class="mt-1 text-sm text-zinc-400">
				Zero-fork, CORS-enabled post-time &amp; live listening pills for Mastodon and GoToSocial
				apps.
			</p>
		</div>
		<div class="flex flex-wrap items-center gap-2 text-xs">
			<a
				href="https://github.com/jcrabapple/fediscrobbler/blob/master/docs/fediverse-client-integration.md"
				target="_blank"
				rel="noopener noreferrer"
				class="rounded-md border border-zinc-700 px-3 py-1.5 font-medium text-zinc-200 hover:bg-zinc-800"
			>
				Integration Spec
			</a>
			<!-- eslint-disable svelte/no-navigation-without-resolve -->
			<a
				href="{data.origin}/sdk/fediscrobble-pill.js"
				target="_blank"
				rel="noopener noreferrer"
				class="rounded-md border border-teal-500/40 bg-teal-950/30 px-3 py-1.5 font-medium text-teal-300 hover:bg-teal-950/60"
			>
				Hosted ESM SDK
			</a>
			<!-- eslint-enable svelte/no-navigation-without-resolve -->
		</div>
	</header>

	<!-- Interactive Tester -->
	<section class="mb-8 rounded-xl border border-zinc-800 bg-zinc-900/70 p-6">
		<h2 class="text-base font-semibold text-zinc-100">1. Live API &amp; Pill Tester</h2>
		<p class="mt-1 text-xs text-zinc-400">
			Test any FediScrobble server and handle live in your browser (uses the exact public CORS
			endpoints clients call).
		</p>

		<form
			class="mt-4 grid gap-3 sm:grid-cols-3"
			onsubmit={(e) => {
				e.preventDefault();
				void runPlayground();
			}}
		>
			<div>
				<label for="pg-origin" class="block text-xs font-medium text-zinc-400">
					FediScrobble Origin
				</label>
				<input
					id="pg-origin"
					type="url"
					bind:value={originInput}
					class="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
				/>
			</div>

			<div>
				<label for="pg-handle" class="block text-xs font-medium text-zinc-400">Username</label>
				<input
					id="pg-handle"
					type="text"
					bind:value={handleInput}
					placeholder="jcrabapple"
					class="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
				/>
			</div>

			<div>
				<div class="flex items-center justify-between">
					<label for="pg-ts" class="block text-xs font-medium text-zinc-400">
						Post Timestamp (ISO 8601)
					</label>
					<button
						type="button"
						onclick={setNowTimestamp}
						class="text-[11px] text-teal-400 hover:underline"
					>
						Set to now
					</button>
				</div>
				<input
					id="pg-ts"
					type="text"
					bind:value={tsInput}
					class="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
				/>
			</div>

			<div class="flex flex-wrap items-center gap-3 sm:col-span-3">
				<button
					type="submit"
					disabled={loading}
					class="rounded-md bg-teal-500 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-teal-400 disabled:opacity-50"
				>
					{loading ? 'Fetching…' : 'Test Live Endpoints'}
				</button>

				<button
					type="button"
					onclick={() => (previewTheme = previewTheme === 'dark' ? 'light' : 'dark')}
					class="rounded-md border border-zinc-700 px-3 py-2 text-xs text-zinc-300 hover:bg-zinc-800"
				>
					Preview: {previewTheme === 'dark' ? 'Dark' : 'Light'}
				</button>

				<label class="flex items-center gap-2 text-xs text-zinc-300">
					<input type="checkbox" bind:checked={previewArtwork} class="accent-teal-500" />
					Show cover art
				</label>
			</div>
		</form>

		{#if errorMsg}
			<p class="mt-3 rounded-md border border-red-800 bg-red-950/40 px-3 py-2 text-xs text-red-300">
				{errorMsg}
			</p>
		{/if}

		<!-- Mock Post + Profile Preview -->
		<div
			class="mt-5 rounded-xl border p-5 transition-colors {previewTheme === 'dark'
				? 'border-zinc-800 bg-zinc-950 text-zinc-100'
				: 'border-zinc-300 bg-white text-zinc-900'}"
		>
			<div class="text-[11px] font-semibold tracking-wider uppercase opacity-60">
				Client Render Preview
			</div>

			<div class="mt-3 grid gap-4 md:grid-cols-2">
				<!-- Profile Pill Preview -->
				<div
					class="rounded-lg border p-4 {previewTheme === 'dark'
						? 'border-zinc-800 bg-zinc-900/60'
						: 'border-zinc-200 bg-zinc-50'}"
				>
					<div class="text-xs font-semibold">Profile Header (Live Now Playing)</div>
					<div class="mt-1 text-xs opacity-65">@{handleInput.trim().replace(/^@/, '')}</div>
					<div class="mt-3">
						{#if nowPlayingTrack?.playing && nowPlayingTrack.track && nowPlayingTrack.artist}
							<!-- eslint-disable svelte/no-navigation-without-resolve -->
							<a
								href={nowPlayingTrack.url || '#'}
								target="_blank"
								rel="noopener noreferrer"
								class="inline-flex max-w-full items-center gap-2 rounded-full border px-3 py-1 text-xs transition-colors {previewTheme ===
								'dark'
									? 'border-teal-500/35 bg-teal-500/10 text-zinc-100 hover:border-teal-400'
									: 'border-teal-600/30 bg-teal-50 text-zinc-900 hover:border-teal-600'}"
							>
								{#if previewArtwork && nowPlayingTrack.cover_url}
									<img
										src={nowPlayingTrack.cover_url}
										alt=""
										class="h-5 w-5 shrink-0 rounded-full object-cover"
									/>
								{:else}
									<span
										class="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-teal-500/20 text-[11px] text-teal-400"
									>
										&#9835;
									</span>
								{/if}
								<span class="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400"></span>
								<span class="truncate">
									<span class="font-semibold text-emerald-400">Listening now · </span>
									<strong class="font-semibold">{nowPlayingTrack.artist}</strong>
									<span class="opacity-60"> — </span>
									<span>{nowPlayingTrack.track}</span>
								</span>
							</a>
							<!-- eslint-enable svelte/no-navigation-without-resolve -->
						{:else}
							<span class="text-xs opacity-50">
								{nowPlayingJson
									? 'Not currently playing (pill stays hidden cleanly).'
									: 'Click “Test Live Endpoints” to preview live data.'}
							</span>
						{/if}
					</div>
				</div>

				<!-- Post Pill Preview -->
				<div
					class="rounded-lg border p-4 {previewTheme === 'dark'
						? 'border-zinc-800 bg-zinc-900/60'
						: 'border-zinc-200 bg-zinc-50'}"
				>
					<div class="text-xs font-semibold">Post Card (Listening at Post Time)</div>
					<p class="mt-1.5 text-sm">Just shipped a new release!</p>
					<div class="mt-3.5">
						{#if atTrack?.matched && atTrack.track && atTrack.artist}
							<!-- eslint-disable svelte/no-navigation-without-resolve -->
							<a
								href={atTrack.url || '#'}
								target="_blank"
								rel="noopener noreferrer"
								class="inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors {previewTheme ===
								'dark'
									? 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:border-teal-400'
									: 'border-zinc-300 bg-white text-zinc-800 hover:border-teal-600'}"
							>
								{#if previewArtwork && atTrack.cover_url}
									<img
										src={atTrack.cover_url}
										alt=""
										class="h-4 w-4 shrink-0 rounded-full object-cover"
									/>
								{:else}
									<span
										class="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-teal-500/20 text-[10px] text-teal-400"
									>
										&#9835;
									</span>
								{/if}
								<span class="truncate">
									<span class="opacity-70">Listening to: </span>
									<strong class="font-semibold">{atTrack.artist}</strong>
									<span class="opacity-60"> — </span>
									<span>{atTrack.track}</span>
								</span>
							</a>
							<!-- eslint-enable svelte/no-navigation-without-resolve -->
						{:else}
							<span class="text-xs opacity-50">
								{atJson
									? 'No public scrobble within ±5m of timestamp (pill stays hidden).'
									: 'Click “Test Live Endpoints” to preview post-time match.'}
							</span>
						{/if}
					</div>
				</div>
			</div>
		</div>

		{#if wellKnownJson || nowPlayingJson || atJson}
			<div class="mt-4 grid gap-3 lg:grid-cols-3">
				<div class="rounded-lg border border-zinc-800 bg-zinc-950 p-3">
					<div class="text-[11px] font-semibold text-teal-400">/.well-known/fediscrobble</div>
					<pre class="mt-2 max-h-56 overflow-auto text-[11px] text-zinc-300">{wellKnownJson}</pre>
				</div>
				<div class="rounded-lg border border-zinc-800 bg-zinc-950 p-3">
					<div class="text-[11px] font-semibold text-teal-400">/now-playing</div>
					<pre class="mt-2 max-h-56 overflow-auto text-[11px] text-zinc-300">{nowPlayingJson}</pre>
				</div>
				<div class="rounded-lg border border-zinc-800 bg-zinc-950 p-3">
					<div class="text-[11px] font-semibold text-teal-400">/at?ts=...</div>
					<pre class="mt-2 max-h-56 overflow-auto text-[11px] text-zinc-300">{atJson}</pre>
				</div>
			</div>
		{/if}
	</section>

	<!-- Starter Snippets -->
	<section class="mb-8 rounded-xl border border-zinc-800 bg-zinc-900/70 p-6">
		<div class="flex flex-wrap items-center justify-between gap-3">
			<div>
				<h2 class="text-base font-semibold text-zinc-100">2. Copy-Paste Starter Snippets</h2>
				<p class="mt-1 text-xs text-zinc-400">
					MIT-licensed zero-dependency SDK for web, plus reference clients for Swift &amp; Kotlin.
				</p>
			</div>
			<button
				type="button"
				onclick={copySnippet}
				class="rounded-md border border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
			>
				{copied ? 'Copied!' : 'Copy Snippet'}
			</button>
		</div>

		<div class="mt-4 flex flex-wrap gap-2">
			{#each [['react', 'React / Solarium'], ['webcomponent', 'Web Component'], ['vue', 'Vue / Elk'], ['swift', 'Swift (iOS)'], ['kotlin', 'Kotlin (Android)']] as [id, label] (id)}
				<button
					type="button"
					onclick={() =>
						(activeSnippet = id as 'webcomponent' | 'react' | 'vue' | 'swift' | 'kotlin')}
					class="rounded-md px-3 py-1.5 text-xs font-medium {activeSnippet === id
						? 'bg-teal-500 text-zinc-950'
						: 'border border-zinc-700 text-zinc-300 hover:bg-zinc-800'}"
				>
					{label}
				</button>
			{/each}
		</div>

		<pre
			class="mt-4 overflow-x-auto rounded-lg border border-zinc-800 bg-zinc-950 p-4 text-xs leading-relaxed text-zinc-200">{snippetCode}</pre>
	</section>

	<!-- Recommended User Controls -->
	<section class="rounded-xl border border-zinc-800 bg-zinc-900/70 p-6">
		<h2 class="text-base font-semibold text-zinc-100">
			3. Recommended User Controls &amp; Privacy Guardrails
		</h2>
		<p class="mt-1 text-xs text-zinc-400">
			Solarium ships with these exact preferences so users stay in control of visual density and
			third-party network requests:
		</p>
		<ul class="mt-4 grid gap-3 text-xs text-zinc-300 sm:grid-cols-2">
			<li class="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
				<strong class="text-teal-300">Master toggle</strong> — Disabling it guarantees zero external FediScrobble
				requests anywhere in the app.
			</li>
			<li class="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
				<strong class="text-teal-300">New posts only (hide replies &amp; quotes)</strong> — Keeps busy
				reply threads and quote chains ultra-clean.
			</li>
			<li class="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
				<strong class="text-teal-300">Separate post vs. profile toggles</strong> — Lets users enjoy live
				profile Now Playing even if they prefer minimal timelines.
			</li>
			<li class="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
				<strong class="text-teal-300">Following only &amp; Verified rel=&quot;me&quot; only</strong>
				— Prevents unknown Federated timeline profiles from contacting untrusted third-party domains.
			</li>
			<li class="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
				<strong class="text-teal-300">Show album cover art toggle</strong> — Respects data-saver / strict
				CSP modes by falling back to a local &#9835; icon.
			</li>
			<li class="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
				<strong class="text-teal-300">Never query Direct Messages</strong> — Always skip
				<code class="text-zinc-200">visibility === &quot;direct&quot;</code> and fail silently on timeouts/errors.
			</li>
		</ul>
	</section>
</main>
