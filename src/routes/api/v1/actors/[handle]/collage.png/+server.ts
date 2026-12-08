import type { RequestHandler } from './$types';
import { generateAlbumCollage, type CollageGridSize } from '#lib/server/collage';
import { CORS_HEADERS, corsPreflight, resolvePublicActor } from '#lib/server/public-api';
import type { StatsPeriod } from '#lib/server/scrobble';

export const OPTIONS: RequestHandler = () => corsPreflight();

export const GET: RequestHandler = async ({ params, url }) => {
	const resolved = await resolvePublicActor(params.handle);
	if (!resolved) {
		return new Response('Actor not found', { status: 404, headers: CORS_HEADERS });
	}

	const rawSize = Number.parseInt(url.searchParams.get('size') || '3', 10);
	const size: CollageGridSize = rawSize === 4 || rawSize === 5 ? rawSize : 3;
	const rawPeriod = url.searchParams.get('period');
	const period: StatsPeriod = rawPeriod === '30d' || rawPeriod === 'all' ? rawPeriod : '7d';
	const showLabels = url.searchParams.get('labels') !== '0';

	const collage = await generateAlbumCollage({
		actorId: resolved.actor.id,
		size,
		period,
		showLabels,
		includeFollowersOnly: false
	});

	// Sanitize header value (strip newlines / non-ASCII control chars)
	const safeAltHeader = collage.altText.replace(/[\r\n]+/g, ' ').slice(0, 1000);

	return new Response(new Uint8Array(collage.png), {
		status: 200,
		headers: {
			...CORS_HEADERS,
			'Content-Type': 'image/png',
			'X-Alt-Text': safeAltHeader,
			'Cache-Control': 'public, max-age=300'
		}
	});
};
