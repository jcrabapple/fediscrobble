import { error } from '@sveltejs/kit';
import { extractAuthToken, findAccountByScrobbleToken } from './scrobble';

export const PRIVATE_NO_STORE = { 'Cache-Control': 'private, no-store' };

export async function requireMobileAuth(request: Request, url: URL) {
	const token = extractAuthToken(request, url);
	if (!token) {
		error(401, 'Missing authorization token');
	}

	const match = await findAccountByScrobbleToken(token);
	if (!match) {
		error(401, 'Invalid authorization token');
	}

	return {
		token,
		actor: match.actor,
		account: match.account
	};
}

export type MobileAuthResult =
	| {
			ok: true;
			token: string;
			actor: Awaited<ReturnType<typeof findAccountByScrobbleToken>> extends infer M
				? M extends { actor: infer A }
					? A
					: never
				: never;
			account: NonNullable<Awaited<ReturnType<typeof findAccountByScrobbleToken>>>['account'];
	  }
	| { ok: false; status: number; error: string };

/**
 * Non-throwing mobile auth so every /api/v1/mobile/* response, including 401s,
 * can carry the mandatory `Cache-Control: private, no-store` header.
 */
export async function authenticateMobile(request: Request, url: URL): Promise<MobileAuthResult> {
	const token = extractAuthToken(request, url);
	if (!token) {
		return { ok: false, status: 401, error: 'Missing authorization token' };
	}
	const match = await findAccountByScrobbleToken(token);
	if (!match) {
		return { ok: false, status: 401, error: 'Invalid authorization token' };
	}
	return { ok: true, token, actor: match.actor, account: match.account };
}
