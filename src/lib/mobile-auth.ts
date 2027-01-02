export type OAuthErrorCode =
	'access_denied' | 'invalid_request' | 'temporarily_unavailable' | 'server_error';

export interface MobileAuthQueryParams {
	codeChallenge: string;
	codeChallengeMethod: 'S256';
	state: string;
	redirectUri: string;
}

export function buildMobileAuthQueryString(
	params: MobileAuthQueryParams,
	options?: { forceSwitch?: boolean }
): string {
	const query = new URLSearchParams({
		code_challenge: params.codeChallenge,
		code_challenge_method: params.codeChallengeMethod,
		state: params.state,
		redirect_uri: params.redirectUri
	});
	if (options?.forceSwitch) {
		query.set('switch', '1');
	}
	return query.toString();
}

export function buildMobileActionHref(
	actionName: 'approve' | 'login' | 'cancel',
	params: MobileAuthQueryParams,
	options?: { forceSwitch?: boolean }
): string {
	return `?/${actionName}&${buildMobileAuthQueryString(params, options)}`;
}

export function buildMobileErrorRedirectUrl(
	redirectUri: string,
	errorCode: OAuthErrorCode,
	errorDescription: string,
	state?: string | null
): string {
	const parts = [
		`error=${encodeURIComponent(errorCode)}`,
		`error_description=${encodeURIComponent(errorDescription)}`
	];
	if (state) {
		parts.push(`state=${encodeURIComponent(state)}`);
	}
	return `${redirectUri.trim()}?${parts.join('&')}`;
}
