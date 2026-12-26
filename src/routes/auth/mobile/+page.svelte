<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import FormField from '#lib/components/FormField.svelte';
	import { buildMobileActionHref, buildMobileAuthQueryString } from '#lib/mobile-auth';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();
	let approving = $state(false);
	let signingIn = $state(false);
	let errorDismissed = $state(false);
	let handleInput = $state<HTMLInputElement | null>(null);
	let handleValue = $derived(
		form && 'handle' in form && typeof form.handle === 'string' ? form.handle : data.prefillHandle
	);
	let serverError = $derived(
		!errorDismissed && form && 'error' in form && typeof form.error === 'string' ? form.error : null
	);
	let approveAction = $derived(
		buildMobileActionHref('approve', data.params, { forceSwitch: data.forceSwitch })
	);
	let loginAction = $derived(
		buildMobileActionHref('login', data.params, { forceSwitch: data.forceSwitch })
	);
	let switchHref = $derived(
		`${resolve('/auth/mobile')}?${buildMobileAuthQueryString(data.params, { forceSwitch: true })}`
	);
</script>

<svelte:head>
	<title>Authorize FediScrobble for Android · FediScrobble</title>
</svelte:head>

<main class="mx-auto max-w-lg px-4 py-10 sm:px-6">
	<section class="fs-panel-warm p-6 sm:p-8">
		<p class="fs-meta font-semibold tracking-wider text-[var(--fs-accent)] uppercase">
			Android app pairing
		</p>
		<h1 class="fs-h2 mt-1.5 text-2xl font-bold">Connect FediScrobble for Android</h1>
		<p class="fs-body mt-2 text-[var(--fs-muted)]">
			This issues a dedicated scrobble token for your Android device so it can submit live listening
			activity and read your recent spins.
		</p>

		{#if serverError}
			<p
				id="mobile-handle-error"
				role="alert"
				class="fs-meta mt-4 rounded-lg border border-[var(--fs-danger)]/40 bg-[var(--fs-danger)]/10 px-3.5 py-2.5 text-[var(--fs-danger)]"
			>
				{serverError}
			</p>
		{/if}

		{#if data.signedInUser}
			<div class="fs-panel mt-6 p-4">
				<div class="flex items-center gap-3.5">
					{#if data.signedInUser.avatarUrl}
						<img
							src={data.signedInUser.avatarUrl}
							alt=""
							class="h-12 w-12 shrink-0 rounded-full object-cover ring-2 ring-[var(--fs-accent)]/35"
						/>
					{:else}
						<div
							class="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--fs-accent)]/20 text-lg font-bold text-[var(--fs-accent)]"
						>
							{data.signedInUser.username.slice(0, 1).toUpperCase()}
						</div>
					{/if}
					<div class="min-w-0">
						<p class="fs-body truncate font-semibold text-[var(--fs-ink)]">
							{data.signedInUser.displayName}
						</p>
						<p class="fs-meta truncate text-[var(--fs-muted)]">
							{data.signedInUser.handle} · {data.signedInUser.instanceDomain}
						</p>
					</div>
				</div>

				<form
					method="POST"
					action={approveAction}
					use:enhance={() => {
						approving = true;
						errorDismissed = false;
						return async ({ result, update }) => {
							if (result.type !== 'redirect') {
								approving = false;
							}
							await update({ reset: false });
						};
					}}
					class="mt-5 flex flex-col gap-3"
				>
					<input type="hidden" name="code_challenge" value={data.params.codeChallenge} />
					<input
						type="hidden"
						name="code_challenge_method"
						value={data.params.codeChallengeMethod}
					/>
					<input type="hidden" name="state" value={data.params.state} />
					<input type="hidden" name="redirect_uri" value={data.params.redirectUri} />
					<ActionButton
						type="submit"
						pending={approving}
						pendingLabel="Continuing…"
						class="fs-btn-primary w-full"
					>
						Continue as @{data.signedInUser.username}
					</ActionButton>
				</form>
			</div>

			<div class="mt-4 text-center">
				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				<a
					href={switchHref}
					class="fs-meta font-medium text-[var(--fs-muted)] hover:text-[var(--fs-accent)] hover:underline"
				>
					Use a different Fediverse account
				</a>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			</div>
		{:else}
			<form
				method="POST"
				action={loginAction}
				use:enhance={() => {
					signingIn = true;
					errorDismissed = false;
					return async ({ result, update }) => {
						if (result.type !== 'redirect') {
							signingIn = false;
						}
						await update({ reset: false });
						if (result.type === 'failure') {
							handleInput?.focus();
						}
					};
				}}
				class="mt-6 space-y-4"
			>
				<input type="hidden" name="code_challenge" value={data.params.codeChallenge} />
				<input type="hidden" name="code_challenge_method" value={data.params.codeChallengeMethod} />
				<input type="hidden" name="state" value={data.params.state} />
				<input type="hidden" name="redirect_uri" value={data.params.redirectUri} />

				<FormField id="mobile-handle" label="Your Fediverse handle or server">
					<input
						bind:this={handleInput}
						id="mobile-handle"
						type="text"
						name="handle"
						required
						autocomplete="username"
						autocorrect="off"
						autocapitalize="none"
						spellcheck={false}
						enterkeyhint="done"
						value={handleValue}
						aria-invalid={serverError ? 'true' : 'false'}
						aria-describedby={serverError ? 'mobile-handle-error' : undefined}
						oninput={() => {
							if (!errorDismissed && form && 'error' in form && form.error) {
								errorDismissed = true;
							}
						}}
						placeholder="@you@mastodon.social"
						class="fs-input w-full"
					/>
				</FormField>

				<ActionButton
					type="submit"
					pending={signingIn}
					pendingLabel="Connecting…"
					class="fs-btn-primary w-full"
				>
					Sign in with Fediverse
				</ActionButton>
			</form>
		{/if}
	</section>
</main>
