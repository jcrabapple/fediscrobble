import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import {
	OAUTH_SCOPES,
	OAUTH_STATE_COOKIE_NAME,
	createMobileAuthCode,
	createOAuthState,
	ensureOAuthApp,
	isAllowedMobileRedirectUri,
	isValidPkceChallenge,
	normalizeInstanceDomain
} from '#lib/server/auth';
import { getPublicOrigin } from '#lib/server/federation';

interface MobileAuthParams {
	codeChallenge: string;
	codeChallengeMethod: 'S256';
	state: string;
	redirectUri: string;
}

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
		error(400, 'Invalid mobile authorization request parameters.');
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
		params,
		prefillHandle,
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
		let instanceDomain: string;
		try {
			instanceDomain = normalizeInstanceDomain(rawHandle);
		} catch (err) {
			return fail(400, {
				error: err instanceof Error ? err.message : 'Invalid Fediverse handle',
				handle: rawHandle
			});
		}

		const isDevLoopback =
			process.env.NODE_ENV !== 'production' &&
			(url.hostname === 'localhost' || url.hostname === '127.0.0.1');
		const origin = isDevLoopback ? url.origin : getPublicOrigin(url.origin);
		const callbackUri = `${origin}/auth/callback`;

		let app: Awaited<ReturnType<typeof ensureOAuthApp>>;
		try {
			app = await ensureOAuthApp(instanceDomain, callbackUri, origin);
		} catch (err) {
			return fail(502, {
				error: err instanceof Error ? err.message : `Could not reach ${instanceDomain}`,
				handle: rawHandle
			});
		}

		const oauthState = await createOAuthState(instanceDomain, callbackUri, {
			redirectUri: params.redirectUri,
			codeChallenge: params.codeChallenge,
			state: params.state
		});
		const isSecure = origin.startsWith('https://') || url.protocol === 'https:';

		cookies.set(OAUTH_STATE_COOKIE_NAME, oauthState, {
			path: '/auth/callback',
			httpOnly: true,
			sameSite: 'lax',
			secure: isSecure,
			maxAge: 600
		});

		const authUrl = new URL(`https://${instanceDomain}/oauth/authorize`);
		authUrl.searchParams.set('client_id', app.clientId);
		authUrl.searchParams.set('scope', OAUTH_SCOPES);
		authUrl.searchParams.set('redirect_uri', callbackUri);
		authUrl.searchParams.set('response_type', 'code');
		authUrl.searchParams.set('state', oauthState);

		redirect(302, authUrl.toString(), { external: true });
	}
};
