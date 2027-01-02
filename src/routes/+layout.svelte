<script lang="ts">
	import './layout.css';
	import { tick } from 'svelte';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import favicon from '#lib/assets/favicon.svg';
	import { announcer } from '#lib/announcer.svelte';
	import MotionToggle from '#lib/components/MotionToggle.svelte';
	import SearchTypeahead from '#lib/components/SearchTypeahead.svelte';
	import { initMotionPreference } from '#lib/motion.svelte';
	import { isViewerProfilePath } from '#lib/profile-navigation';
	import { scrollFade } from '#lib/scroll-fade';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();
	let scrolled = $state(false);
	let avatarMenuOpen = $state(false);
	let avatarTriggerEl = $state<HTMLButtonElement | null>(null);
	let avatarDisclosureEl = $state<HTMLDivElement | null>(null);

	$effect(() => initMotionPreference());

	let pathname = $derived(page.url.pathname);
	let isViewerProfile = $derived(isViewerProfilePath(pathname, data.viewer?.username));

	$effect(() => {
		void pathname;
		avatarMenuOpen = false;
	});

	async function closeAvatarMenu(restoreFocus = false) {
		avatarMenuOpen = false;
		if (restoreFocus) {
			await tick();
			if (avatarTriggerEl?.isConnected) {
				avatarTriggerEl.focus();
			}
		}
	}

	function handleWindowPointerDown(e: PointerEvent) {
		if (
			avatarMenuOpen &&
			avatarDisclosureEl &&
			e.target instanceof Node &&
			!avatarDisclosureEl.contains(e.target)
		) {
			avatarMenuOpen = false;
		}
	}

	function handleWindowKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape' && avatarMenuOpen) {
			e.preventDefault();
			void closeAvatarMenu(true);
		}
	}
</script>

<svelte:window
	onscroll={() => {
		scrolled = window.scrollY > 12;
	}}
	onpointerdown={handleWindowPointerDown}
	onkeydown={handleWindowKeydown}
/>

<svelte:head>
	<link rel="icon" type="image/svg+xml" href={favicon} />
	<link rel="icon" href="/favicon.ico" sizes="32x32" />
	<link rel="apple-touch-icon" href="/apple-touch-icon.png" />
	<meta name="theme-color" content="#0b0e13" />
</svelte:head>

<div class="flex min-h-dvh flex-col text-[var(--fs-ink)] antialiased">
	<a
		href="#main-content"
		class="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-lg focus:bg-[var(--fs-accent)] focus:px-3.5 focus:py-2 focus:text-sm focus:font-semibold focus:text-[var(--fs-accent-ink)]"
	>
		Skip to main content
	</a>
	<header
		class="sticky top-0 z-40 transition-colors duration-150 {scrolled
			? 'border-b border-[var(--fs-line)] bg-[#0b0e13]/92 backdrop-blur-md'
			: 'border-b border-transparent bg-transparent'}"
	>
		<div
			class="mx-auto flex max-w-6xl items-center justify-between gap-1.5 px-2.5 py-2.5 sm:gap-4 sm:px-6 sm:py-3.5"
		>
			<a href={resolve('/')} class="group flex min-h-11 shrink-0 items-center gap-1.5 sm:gap-2.5">
				<img
					src={favicon}
					alt=""
					class="h-6 w-6 transition-transform duration-200 group-hover:rotate-45 sm:h-8 sm:w-8"
				/>
				<span class="text-base font-bold tracking-tight text-[var(--fs-ink)] sm:text-xl">
					Fedi<span class="text-[var(--fs-accent)]">Scrobble</span>
				</span>
			</a>

			<nav aria-label="Primary" class="hidden items-center gap-7 md:flex">
				<a
					href={resolve('/')}
					aria-current={pathname === '/' ? 'page' : undefined}
					class="fs-nav-link shrink-0"
				>
					Club
				</a>
				<a
					href={resolve('/listens')}
					aria-current={pathname.startsWith('/listens') ? 'page' : undefined}
					class="fs-nav-link shrink-0"
				>
					Listens
				</a>
				{#if data.viewer}
					<a
						href={resolve('/friends')}
						aria-current={pathname.startsWith('/friends') ? 'page' : undefined}
						class="fs-nav-link shrink-0"
					>
						Listening room
					</a>
				{/if}
				<a
					href={resolve('/compare')}
					aria-current={pathname.startsWith('/compare') ? 'page' : undefined}
					class="fs-nav-link shrink-0"
				>
					Taste match
				</a>
				<a
					href={resolve('/tags')}
					aria-current={pathname === '/tags' || pathname.startsWith('/tag/') ? 'page' : undefined}
					class="fs-nav-link shrink-0"
				>
					Tags
				</a>
			</nav>

			<div class="flex shrink-0 items-center gap-1 sm:gap-2.5">
				<SearchTypeahead isSignedIn={Boolean(data.viewer)} />
				{#if data.viewer}
					<div bind:this={avatarDisclosureEl} class="relative">
						<button
							bind:this={avatarTriggerEl}
							type="button"
							aria-expanded={avatarMenuOpen}
							aria-controls="header-account-disclosure"
							aria-label={`Account options for ${data.viewer.username}`}
							onclick={() => {
								avatarMenuOpen = !avatarMenuOpen;
							}}
							class="flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full border px-2 py-1 transition-colors duration-150 sm:gap-2 sm:px-2.5 {isViewerProfile ||
							pathname.startsWith('/settings')
								? 'border-[var(--fs-accent)] bg-[var(--fs-surface-raised)] text-[var(--fs-ink)]'
								: 'border-[var(--fs-control-border)] bg-[var(--fs-surface)] text-[var(--fs-ink)] hover:border-[#5b7196]'}"
						>
							{#if data.viewer.avatarUrl}
								<img src={data.viewer.avatarUrl} alt="" class="h-6 w-6 rounded-full object-cover" />
							{:else}
								<span
									aria-hidden="true"
									class="fs-meta inline-flex h-6 w-6 items-center justify-center rounded-full bg-[var(--fs-accent)]/20 font-semibold text-[var(--fs-accent)]"
								>
									{data.viewer.username.slice(0, 1).toUpperCase()}
								</span>
							{/if}
							<span class="fs-meta sr-only max-w-28 truncate font-medium sm:not-sr-only sm:inline">
								{data.viewer.username}
							</span>
							<span aria-hidden="true" class="text-[10px] text-[var(--fs-muted)]">▾</span>
						</button>

						{#if avatarMenuOpen}
							<div
								id="header-account-disclosure"
								class="fs-panel absolute right-0 z-50 mt-2 w-52 overflow-hidden bg-[var(--fs-surface)] p-1.5 shadow-2xl"
							>
								<a
									href={resolve('/users/[identifier]', { identifier: data.viewer.username })}
									aria-current={isViewerProfile ? 'page' : undefined}
									onclick={() => void closeAvatarMenu(false)}
									class="fs-meta flex min-h-10 items-center rounded-lg px-3 py-2 font-medium text-[var(--fs-ink)] hover:bg-[var(--fs-surface-raised)]"
								>
									Your profile
								</a>
								<a
									href={resolve('/settings')}
									aria-current={pathname.startsWith('/settings') ? 'page' : undefined}
									onclick={() => void closeAvatarMenu(false)}
									class="fs-meta flex min-h-10 items-center rounded-lg px-3 py-2 font-medium text-[var(--fs-ink)] hover:bg-[var(--fs-surface-raised)]"
								>
									Settings
								</a>
								<form
									method="POST"
									action="/auth/logout"
									class="mt-1 border-t border-[var(--fs-line)] pt-1"
								>
									<button
										type="submit"
										class="fs-meta flex min-h-10 w-full cursor-pointer items-center rounded-lg px-3 py-2 text-left font-medium text-[var(--fs-muted)] hover:bg-[var(--fs-surface-raised)] hover:text-[var(--fs-danger)]"
									>
										Sign out
									</button>
								</form>
							</div>
						{/if}
					</div>
				{:else if pathname !== '/'}
					<a
						href={resolve('/')}
						class="fs-btn-primary min-h-11 whitespace-nowrap max-sm:px-2.5! max-sm:py-1.5! max-sm:text-xs!"
					>
						Sign in
					</a>
				{/if}
			</div>
		</div>

		<div class="border-t border-[var(--fs-line)]/70 md:hidden">
			<nav
				aria-label="Primary mobile"
				use:scrollFade
				class="fs-scroll-fade flex items-center gap-6 overflow-x-auto px-4 py-0.5"
			>
				<a
					href={resolve('/')}
					aria-current={pathname === '/' ? 'page' : undefined}
					class="fs-nav-link shrink-0"
				>
					Club
				</a>
				<a
					href={resolve('/listens')}
					aria-current={pathname.startsWith('/listens') ? 'page' : undefined}
					class="fs-nav-link shrink-0"
				>
					Listens
				</a>
				{#if data.viewer}
					<a
						href={resolve('/friends')}
						aria-current={pathname.startsWith('/friends') ? 'page' : undefined}
						class="fs-nav-link shrink-0"
					>
						Listening room
					</a>
				{/if}
				<a
					href={resolve('/compare')}
					aria-current={pathname.startsWith('/compare') ? 'page' : undefined}
					class="fs-nav-link shrink-0"
				>
					Taste match
				</a>
				<a
					href={resolve('/tags')}
					aria-current={pathname === '/tags' || pathname.startsWith('/tag/') ? 'page' : undefined}
					class="fs-nav-link shrink-0"
				>
					Tags
				</a>
			</nav>
		</div>
	</header>

	<div id="main-content" tabindex="-1" class="min-w-0 flex-1 scroll-mt-[var(--fs-header-offset)]">
		{@render children()}
	</div>

	<footer class="mt-16 border-t border-[var(--fs-line)] py-8">
		<div
			class="fs-meta mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 text-[var(--fs-muted)] sm:px-6"
		>
			<p>FediScrobble · Open music scrobbling across ActivityPub, ListenBrainz, and ATProto.</p>
			<div class="flex flex-wrap items-center gap-5">
				<a href={resolve('/tags')} class="hover:text-[var(--fs-ink)]">Tags</a>
				<a href={resolve('/apps')} class="hover:text-[var(--fs-ink)]">Apps &amp; extensions</a>
				<a href={resolve('/developers')} class="hover:text-[var(--fs-ink)]">Developers</a>
				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				<a
					href="/.well-known/fediscrobble"
					target="_blank"
					rel="noopener noreferrer"
					class="hover:text-[var(--fs-ink)]"
				>
					Node discovery
				</a>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
				<a
					href="https://github.com/jcrabapple/fediscrobble"
					target="_blank"
					rel="noopener noreferrer"
					class="hover:text-[var(--fs-ink)]"
				>
					GitHub
				</a>
				<MotionToggle />
			</div>
		</div>
	</footer>

	<div class="sr-only">
		<div role="status" aria-live="polite" aria-atomic="true">{announcer.polite}</div>
		<div role="alert" aria-live="assertive" aria-atomic="true">{announcer.assertive}</div>
	</div>
</div>
