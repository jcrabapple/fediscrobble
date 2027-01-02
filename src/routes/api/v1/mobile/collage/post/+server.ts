import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { generateAlbumCollage, type CollageGridSize } from '#lib/server/collage';
import { decryptSecret } from '#lib/server/crypto';
import { publishCollageToFediverse } from '#lib/server/federation';
import { PRIVATE_NO_STORE, authenticateMobile } from '#lib/server/mobile';
import { parseStatsPeriod } from '#lib/server/scrobble';

export const POST: RequestHandler = async ({ request, url }) => {
	const auth = await authenticateMobile(request, url);
	if (!auth.ok) {
		return json({ error: auth.error }, { status: auth.status, headers: PRIVATE_NO_STORE });
	}

	const body = (await request.json().catch(() => null)) as {
		size?: number;
		period?: string;
		show_labels?: boolean;
		showLabels?: boolean;
		caption?: string;
		post_to_mastodon?: boolean;
		postToMastodon?: boolean;
		mastodon_mode?: string;
		mastodonMode?: string;
	} | null;

	const size: CollageGridSize = body?.size === 4 || body?.size === 5 ? body.size : 3;
	const period = parseStatsPeriod(body?.period);
	const showLabels = body?.show_labels ?? body?.showLabels ?? true;
	const postToMastodon = Boolean(body?.post_to_mastodon ?? body?.postToMastodon);
	const rawMode = body?.mastodon_mode ?? body?.mastodonMode;
	const mastodonMode = rawMode === 'boost' || rawMode === 'native' ? rawMode : undefined;

	const collage = await generateAlbumCollage({
		actorId: auth.actor.id,
		size,
		period,
		showLabels,
		publicOnly: true
	});

	if (collage.albums.length === 0) {
		return json(
			{ error: 'No public album plays found for this period' },
			{ status: 400, headers: PRIVATE_NO_STORE }
		);
	}

	const result = await publishCollageToFediverse({
		actorId: auth.actor.id,
		username: auth.account.username,
		instanceDomain: auth.account.instanceDomain,
		accessToken: decryptSecret(auth.account.accessToken),
		size,
		period,
		png: collage.png,
		altText: collage.altText,
		caption: typeof body?.caption === 'string' ? body.caption : undefined,
		postToMastodon,
		mastodonMode
	});

	return json(
		{
			...result,
			alt_text: collage.altText,
			album_count: collage.albums.length
		},
		{ headers: PRIVATE_NO_STORE }
	);
};
