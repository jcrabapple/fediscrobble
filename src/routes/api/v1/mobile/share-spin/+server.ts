import { isHttpError, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { decryptSecret } from '#lib/server/crypto';
import { PRIVATE_NO_STORE, authenticateMobile } from '#lib/server/mobile';
import { shareAccountSpin } from '#lib/server/share-spin';

export const POST: RequestHandler = async ({ request, url }) => {
	const auth = await authenticateMobile(request, url);
	if (!auth.ok) {
		return json({ error: auth.error }, { status: auth.status, headers: PRIVATE_NO_STORE });
	}
	const match = auth;

	const body = (await request.json().catch(() => null)) as {
		scrobble_id?: string;
		use_now_playing?: boolean;
		comment?: string;
		post_to_mastodon?: boolean;
		mastodon_mode?: string;
	} | null;

	const mastodonMode =
		body?.mastodon_mode === 'boost' || body?.mastodon_mode === 'native'
			? body.mastodon_mode
			: undefined;

	try {
		const result = await shareAccountSpin({
			actorId: match.actor.id,
			username: match.account.username,
			instanceDomain: match.account.instanceDomain,
			accessToken: decryptSecret(match.account.accessToken),
			scrobbleId: body?.scrobble_id,
			useNowPlaying: body?.use_now_playing,
			comment: typeof body?.comment === 'string' ? body.comment : undefined,
			postToMastodon: Boolean(body?.post_to_mastodon),
			mastodonMode,
			fallbackNowPlayingReleaseCover: true,
			missingTargetMessage: 'Provide scrobble_id or use_now_playing'
		});

		return json(result, { headers: PRIVATE_NO_STORE });
	} catch (err) {
		if (isHttpError(err)) {
			return json({ error: err.body.message }, { status: err.status, headers: PRIVATE_NO_STORE });
		}
		throw err;
	}
};
