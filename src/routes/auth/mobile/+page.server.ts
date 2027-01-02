import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import {
	buildMobileErrorRedirectUrl,
	type MobileAuthQueryParams,
	type OAuthErrorCode
} from '#lib/mobile-auth';
import {
	createMobileAuthCode,
	isAllowedMobileRedirectUri,
	isValidPkceChallenge,
	prepareMastodonOAuthLogin
} from '#lib/server/auth';

type MobileAuthParams = MobileAuthQueryParams;

function formStr(formData: FormData, key: string): string {
	const val = formData.get(key);
	return typeof val === 'string' ? val.trim() : '';
}

function validateMobileParams(
	codeChallenge: string,
	codeChallengeMethod: string,
	state: string,
	redirectUri: string
): MobileAuthParams | null {
	if (!isValidPkceChallenge(codeChallenge)) return null;
	if (codeChallengeMethod !== 'S256') return null;
	if (state.length < 8 || state.length > 128) return null;
	if (!isAllowedMobileRedirectUri(redirectUri)) return null;
	return {
		codeChallenge,
		codeChallengeMethod: 'S256',
		state,
		redirectUri
	};
}

export const load: PageServerLoad = ({ url, locals }) => {
	const codeChallenge = (url.searchParams.get('code_challenge') ?? '').trim();
	const codeChallengeMethod = (url.searchParams.get('code_challenge_method') ?? '').trim();
	const state = (url.searchParams.get('state') ?? '').trim();
	const redirectUri = (url.searchParams.get('redirect_uri') ?? '').trim();
	const prefillHandle = (url.searchParams.get('handle') ?? '').trim();
	const forceSwitch = url.searchParams.get('switch') === '1';

	const params = validateMobileParams(codeChallenge, codeChallengeMethod, state, redirectUri);
	if (!params) {
		return {
			invalidRequest: {
				message:
					'This authorization request is missing required sign-in parameters or they are invalid.',
				returnRedirectUri: isAllowedMobileRedirectUri(redirectUri) ? redirectUri : null,
				state: state && state.length <= 128 ? state : null
			},
			params: null,
			prefillHandle: '',
			forceSwitch: false,
			signedInUser: null
		};
	}

	const signedInUser =
		locals.user && !forceSwitch
			? {
					username: locals.user.account.username,
					handle: locals.user.actor.handle,
					displayName: locals.user.actor.displayName || locals.user.account.username,
					avatarUrl: locals.user.actor.avatarUrl,
					instanceDomain: locals.user.account.instanceDomain
				}
			: null;

	return {
		invalidRequest: null,
		params,
		prefillHandle,
		forceSwitch,
		signedInUser
	};
};

export const actions: Actions = {
	approve: async ({ request, locals }) => {
		if (!locals.user) {
			return fail(401, { error: 'Please sign in with your Fediverse handle.' });
		}
		const formData = await request.formData();
		const params = validateMobileParams(
			formStr(formData, 'code_challenge'),
			formStr(formData, 'code_challenge_method'),
			formStr(formData, 'state'),
			formStr(formData, 'redirect_uri')
		);
		if (!params) {
			return fail(400, { error: 'Invalid mobile authorization parameters.' });
		}

		const code = await createMobileAuthCode(
			locals.user.actor.id,
			params.codeChallenge,
			params.redirectUri
		);
		const target = `${params.redirectUri}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(params.state)}`;
		redirect(302, target, { external: true });
	},

	login: async ({ request, url, cookies }) => {
		const formData = await request.formData();
		const params = validateMobileParams(
			formStr(formData, 'code_challenge'),
			formStr(formData, 'code_challenge_method'),
			formStr(formData, 'state'),
			formStr(formData, 'redirect_uri')
		);
		if (!params) {
			return fail(400, { error: 'Invalid mobile authorization parameters.' });
		}

		const rawHandle = formStr(formData, 'handle');
		const result = await prepareMastodonOAuthLogin({
			rawHandle,
			url,
			cookies,
			mobile: {
				redirectUri: params.redirectUri,
				codeChallenge: params.codeChallenge,
				state: params.state
			},
			invalidHandleFallback: 'Invalid Fediverse handle'
		});
		if (!result.ok) {
			return fail(result.status, {
				error: result.error,
				handle: rawHandle
			});
		}

		redirect(302, result.authorizeUrl, { external: true });
	},

	cancel: async ({ request }) => {
		const formData = await request.formData();
		const redirectUri = formStr(formData, 'redirect_uri');
		const state = formStr(formData, 'state');
		const rawErrorCode = formStr(formData, 'error_code');

		if (!isAllowedMobileRedirectUri(redirectUri)) {
			return fail(400, {
				error: 'Invalid mobile callback URI. Please restart sign-in from the FediScrobble app.'
			});
		}

		const errorCode: OAuthErrorCode =
			rawErrorCode === 'invalid_request' ? 'invalid_request' : 'access_denied';
		const description =
			errorCode === 'invalid_request'
				? 'Invalid mobile authorization request parameters.'
				: 'Sign-in was cancelled.';
		const safeState = state && state.length <= 128 ? state : null;

		redirect(302, buildMobileErrorRedirectUrl(redirectUri, errorCode, description, safeState), {
			external: true
		});
	}
};
