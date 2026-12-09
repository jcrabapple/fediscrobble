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

	// Sanitize header value to visible ASCII (HTTP headers reject non-ISO-8859-1 chars like CJK/emoji)
	const safeAltHeader = collage.altText
		.normalize('NFKD')
		.replace(/[\r\n]+/g, ' ')
		.replace(/[^\x20-\x7e]/g, '')
		.trim()
		.slice(0, 1000);

	return new Response(new Uint8Array(collage.png), {
		status: 200,
		headers: {
			...CORS_HEADERS,
			'Content-Type': 'image/png',
			'X-Alt-Text': safeAltHeader,
			'Cache-Control': 'no-cache, no-store, must-revalidate'
		}
	});
};
