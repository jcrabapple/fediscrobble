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
	let cancelling = $state(false);
	let errorDismissed = $state(false);
	let handleInput = $state<HTMLInputElement | null>(null);
	let handleValue = $derived(
		form && 'handle' in form && typeof form.handle === 'string' ? form.handle : data.prefillHandle
	);
	let serverError = $derived(
		!errorDismissed && form && 'error' in form && typeof form.error === 'string' ? form.error : null
	);
	let approveAction = $derived(
		data.params
			? buildMobileActionHref('approve', data.params, { forceSwitch: data.forceSwitch })
			: ''
	);
	let loginAction = $derived(
		data.params
			? buildMobileActionHref('login', data.params, { forceSwitch: data.forceSwitch })
			: ''
	);
	let cancelAction = $derived(
		data.params
			? buildMobileActionHref('cancel', data.params, { forceSwitch: data.forceSwitch })
			: '?/cancel'
	);
	let switchHref = $derived(
		data.params
			? `${resolve('/auth/mobile')}?${buildMobileAuthQueryString(data.params, { forceSwitch: true })}`
			: ''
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

		{#if data.invalidRequest}
			<div
				role="alert"
				class="mt-5 flex items-start gap-2.5 rounded-lg border border-[var(--fs-danger)]/40 bg-[var(--fs-danger)]/10 px-3.5 py-3 text-[var(--fs-danger)]"
			>
				<svg
					aria-hidden="true"
					viewBox="0 0 20 20"
					fill="currentColor"
					class="mt-0.5 h-4 w-4 shrink-0"
				>
					<path
						fill-rule="evenodd"
						d="M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Zm-8-5a.75.75 0 0 1 .75.75v4.5a.75.75 0 0 1-1.5 0v-4.5A.75.75 0 0 1 10 5Zm0 10a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z"
						clip-rule="evenodd"
					/>
				</svg>
				<div class="space-y-1">
					<p class="fs-meta font-semibold">Invalid authorization request</p>
					<p class="fs-meta text-[var(--fs-danger)]/90">{data.invalidRequest.message}</p>
				</div>
			</div>

			{#if serverError}
				<p
					role="alert"
					class="fs-meta mt-4 rounded-lg border border-[var(--fs-danger)]/40 bg-[var(--fs-danger)]/10 px-3.5 py-2.5 text-[var(--fs-danger)]"
				>
					{serverError}
				</p>
			{/if}

			{#if data.invalidRequest.returnRedirectUri}
				<form
					method="POST"
					action={cancelAction}
					use:enhance={() => {
						cancelling = true;
						errorDismissed = false;
						return async ({ result, update }) => {
							if (result.type !== 'redirect') {
								cancelling = false;
							}
							await update({ reset: false });
						};
					}}
					class="mt-6 flex flex-col gap-3"
				>
					<input type="hidden" name="redirect_uri" value={data.invalidRequest.returnRedirectUri} />
					{#if data.invalidRequest.state}
						<input type="hidden" name="state" value={data.invalidRequest.state} />
					{/if}
					<input type="hidden" name="error_code" value="invalid_request" />
					<ActionButton
						type="submit"
						pending={cancelling}
						pendingLabel="Returning…"
						class="fs-btn-secondary min-h-12 w-full"
					>
						Return to app
					</ActionButton>
				</form>
				<p class="fs-meta mt-3 text-center text-[var(--fs-muted)]">
					Returning sends you back to FediScrobble so you can start a fresh sign-in.
				</p>
			{:else}
				<p class="fs-body mt-5 text-[var(--fs-muted)]">
					Close this tab and restart sign-in from the FediScrobble app to generate a new
					authorization link.
				</p>
			{/if}
		{:else if data.params}
			<p class="fs-body mt-2 text-[var(--fs-muted)]">
				This issues a dedicated scrobble token for your Android device so it can submit live
				listening activity and read your recent spins.
			</p>

			{#if serverError}
				<div
					id="mobile-handle-error"
					role="alert"
					class="fs-meta mt-4 flex items-start gap-2.5 rounded-lg border border-[var(--fs-danger)]/40 bg-[var(--fs-danger)]/10 px-3.5 py-2.5 text-[var(--fs-danger)]"
				>
					<svg
						aria-hidden="true"
						viewBox="0 0 20 20"
						fill="currentColor"
						class="mt-0.5 h-4 w-4 shrink-0"
					>
						<path
							fill-rule="evenodd"
							d="M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Zm-8-5a.75.75 0 0 1 .75.75v4.5a.75.75 0 0 1-1.5 0v-4.5A.75.75 0 0 1 10 5Zm0 10a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z"
							clip-rule="evenodd"
						/>
					</svg>
					<p>{serverError}</p>
				</div>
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
								aria-hidden="true"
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
							class="fs-btn-primary min-h-12 w-full"
						>
							Continue as @{data.signedInUser.username}
						</ActionButton>
					</form>

					<form
						method="POST"
						action={cancelAction}
						use:enhance={() => {
							cancelling = true;
							errorDismissed = false;
							return async ({ result, update }) => {
								if (result.type !== 'redirect') {
									cancelling = false;
								}
								await update({ reset: false });
							};
						}}
						class="mt-3"
					>
						<input type="hidden" name="state" value={data.params.state} />
						<input type="hidden" name="redirect_uri" value={data.params.redirectUri} />
						<ActionButton
							type="submit"
							pending={cancelling}
							pendingLabel="Returning…"
							class="fs-btn-secondary min-h-12 w-full"
						>
							Cancel and return to app
						</ActionButton>
					</form>

					<p class="fs-meta mt-3 text-center text-[var(--fs-muted)]">
						Canceling returns you safely to FediScrobble for Android.
					</p>
				</div>

				<div class="mt-4 text-center">
					<!-- eslint-disable svelte/no-navigation-without-resolve -->
					<a href={switchHref} class="fs-meta fs-link fs-link-muted">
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
					<input
						type="hidden"
						name="code_challenge_method"
						value={data.params.codeChallengeMethod}
					/>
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
						class="fs-btn-primary min-h-12 w-full"
					>
						Sign in with Fediverse
					</ActionButton>
				</form>

				<form
					method="POST"
					action={cancelAction}
					use:enhance={() => {
						cancelling = true;
						errorDismissed = false;
						return async ({ result, update }) => {
							if (result.type !== 'redirect') {
								cancelling = false;
							}
							await update({ reset: false });
						};
					}}
					class="mt-3"
				>
					<input type="hidden" name="state" value={data.params.state} />
					<input type="hidden" name="redirect_uri" value={data.params.redirectUri} />
					<ActionButton
						type="submit"
						pending={cancelling}
						pendingLabel="Returning…"
						class="fs-btn-secondary min-h-12 w-full"
					>
						Cancel and return to app
					</ActionButton>
				</form>

				<p class="fs-meta mt-3 text-center text-[var(--fs-muted)]">
					Canceling returns you safely to FediScrobble for Android.
				</p>
			{/if}
		{/if}
	</section>
</main>
