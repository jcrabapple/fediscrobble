<script lang="ts">
	import './layout.css';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import favicon from '#lib/assets/favicon.svg';
	import { announcer } from '#lib/announcer.svelte';
	import MotionToggle from '#lib/components/MotionToggle.svelte';
	import { initMotionPreference } from '#lib/motion.svelte';
	import { scrollFade } from '#lib/scroll-fade';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();
	let scrolled = $state(false);

	$effect(() => initMotionPreference());

	let pathname = $derived(page.url.pathname);
	let lowerPathname = $derived(pathname.toLowerCase());
	let isViewerProfile = $derived.by(() => {
		if (!data.viewer) return false;
		const encoded = encodeURIComponent(data.viewer.username).toLowerCase();
		const usersPrefix = `/users/${encoded}`;
		const atPrefix = `/@${encoded}`;
		return (
			lowerPathname === usersPrefix ||
			lowerPathname === `${usersPrefix}/likes` ||
			lowerPathname === atPrefix ||
			lowerPathname === `${atPrefix}/likes`
		);
	});
</script>

<svelte:window
	onscroll={() => {
		scrolled = window.scrollY > 12;
	}}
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
			class="mx-auto flex max-w-6xl items-center justify-between gap-2 px-3 py-3.5 sm:gap-4 sm:px-6"
		>
			<a href={resolve('/')} class="group flex shrink-0 items-center gap-1.5 sm:gap-2.5">
				<img
					src={favicon}
					alt=""
					class="h-7 w-7 transition-transform duration-200 group-hover:rotate-45 sm:h-8 sm:w-8"
				/>
				<span class="text-lg font-bold tracking-tight text-[var(--fs-ink)] sm:text-xl">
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
				{#if data.viewer}
					<a
						href={resolve('/friends')}
						aria-current={pathname.startsWith('/friends') ? 'page' : undefined}
						class="fs-nav-link shrink-0"
					>
						Listening room
					</a>
					<a
						href={resolve('/settings')}
						aria-current={pathname.startsWith('/settings') ? 'page' : undefined}
						class="fs-nav-link shrink-0"
					>
						Settings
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
					href={resolve('/developers')}
					aria-current={pathname.startsWith('/developers') ? 'page' : undefined}
					class="fs-nav-link shrink-0"
				>
					Developers
				</a>
			</nav>

			<div class="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
				<MotionToggle />
				{#if data.viewer}
					<a
						href={resolve('/users/[identifier]', { identifier: data.viewer.username })}
						aria-current={isViewerProfile ? 'page' : undefined}
						class="flex items-center gap-2 rounded-full border px-2.5 py-1 transition-colors duration-150 {isViewerProfile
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
						<span class="fs-meta sr-only max-w-32 truncate font-medium sm:not-sr-only sm:inline">
							{data.viewer.username}
						</span>
					</a>
					<form method="POST" action="/auth/logout" class="hidden sm:block">
						<button type="submit" class="fs-btn-ghost">Sign out</button>
					</form>
				{:else if pathname !== '/'}
					<a href={resolve('/')} class="fs-btn-primary max-sm:px-3! max-sm:text-xs!">Sign in</a>
				{/if}
			</div>
		</div>

		<div class="border-t border-[var(--fs-line)]/70 md:hidden">
			<nav
				aria-label="Primary mobile"
				use:scrollFade
				class="fs-scroll-fade flex items-center gap-6 overflow-x-auto px-4 py-1.5"
			>
				<a
					href={resolve('/')}
					aria-current={pathname === '/' ? 'page' : undefined}
					class="fs-nav-link shrink-0"
				>
					Club
				</a>
				{#if data.viewer}
					<a
						href={resolve('/friends')}
						aria-current={pathname.startsWith('/friends') ? 'page' : undefined}
						class="fs-nav-link shrink-0"
					>
						Listening room
					</a>
					<a
						href={resolve('/settings')}
						aria-current={pathname.startsWith('/settings') ? 'page' : undefined}
						class="fs-nav-link shrink-0"
					>
						Settings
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
					href={resolve('/developers')}
					aria-current={pathname.startsWith('/developers') ? 'page' : undefined}
					class="fs-nav-link shrink-0"
				>
					Developers
				</a>
				{#if data.viewer}
					<form method="POST" action="/auth/logout" class="ml-auto shrink-0 sm:hidden">
						<button
							type="submit"
							class="fs-meta min-h-8 px-2 py-1 font-medium text-[var(--fs-muted)] hover:text-[var(--fs-danger)]"
						>
							Sign out
						</button>
					</form>
				{/if}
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
				<a href={resolve('/developers')} class="hover:text-[var(--fs-ink)]">Client SDK</a>
				<a href={resolve('/compare')} class="hover:text-[var(--fs-ink)]">Taste match</a>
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
					href="https://github.com/jcrabapple/fediscrobble-android"
					target="_blank"
					rel="noopener noreferrer"
					class="hover:text-[var(--fs-ink)]"
				>
					Android app
				</a>
				<a
					href="https://github.com/jcrabapple/fediscrobble"
					target="_blank"
					rel="noopener noreferrer"
					class="hover:text-[var(--fs-ink)]"
				>
					GitHub
				</a>
			</div>
		</div>
	</footer>

	<div class="sr-only">
		<div role="status" aria-live="polite" aria-atomic="true">{announcer.polite}</div>
		<div role="alert" aria-live="assertive" aria-atomic="true">{announcer.assertive}</div>
	</div>
</div>
