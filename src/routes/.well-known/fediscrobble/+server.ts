import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getPublicOrigin } from '#lib/server/federation';
import { CORS_HEADERS, corsPreflight } from '#lib/server/public-api';

export const OPTIONS: RequestHandler = () => corsPreflight();

export const GET: RequestHandler = ({ url }) => {
	const origin = getPublicOrigin(url.origin);
	return json(
		{
			version: '1.0',
			software: 'fediscrobble',
			endpoint: origin,
			listenbrainz_api: origin,
			stream: `${origin}/api/v1/stream/listens`,
			actors: {
				now_playing: `${origin}/api/v1/actors/{handle}/now-playing`,
				top: `${origin}/api/v1/actors/{handle}/top`,
				badge: `${origin}/api/v1/actors/{handle}/badge.svg`,
				collage: `${origin}/api/v1/actors/{handle}/collage.png`
			}
		},
		{
			headers: {
				...CORS_HEADERS,
				'Cache-Control': 'public, max-age=300'
			}
		}
	);
};
