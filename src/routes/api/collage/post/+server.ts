import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { generateAlbumCollage, type CollageGridSize } from '#lib/server/collage';
import { publishCollageToFediverse } from '#lib/server/federation';
import { parseStatsPeriod } from '#lib/server/scrobble';

export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const body = (await request.json().catch(() => null)) as {
		size?: number;
		period?: string;
		showLabels?: boolean;
		caption?: string;
		postToMastodon?: boolean;
		mastodonMode?: string;
	} | null;

	const mastodonMode =
		body?.mastodonMode === 'boost' || body?.mastodonMode === 'native'
			? body.mastodonMode
			: undefined;

	const size: CollageGridSize = body?.size === 4 || body?.size === 5 ? body.size : 3;
	const period = parseStatsPeriod(body?.period);
	const showLabels = body?.showLabels ?? true;

	const collage = await generateAlbumCollage({
		actorId: locals.user.actor.id,
		size,
		period,
		showLabels,
		publicOnly: true
	});

	if (collage.albums.length === 0) {
		error(400, 'No public album plays found for this period');
	}

	const result = await publishCollageToFediverse({
		actorId: locals.user.actor.id,
		username: locals.user.account.username,
		instanceDomain: locals.user.account.instanceDomain,
		accessToken: locals.user.account.accessToken,
		size,
		period,
		png: collage.png,
		altText: collage.altText,
		caption: body?.caption,
		postToMastodon: Boolean(body?.postToMastodon),
		mastodonMode
	});

	return json({
		...result,
		altText: collage.altText,
		albumCount: collage.albums.length
	});
};
