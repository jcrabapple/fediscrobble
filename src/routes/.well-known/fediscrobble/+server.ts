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
			audioscrobbler_api: `${origin}/2.0/`,
			mobile_auth: `${origin}/auth/mobile`,
			mobile_api: `${origin}/api/v1/mobile`,
			stream: `${origin}/api/v1/stream/listens`,
			taste_compare: `${origin}/api/v1/taste/compare?a={handleA}&b={handleB}`,
			actors: {
				now_playing: `${origin}/api/v1/actors/{handle}/now-playing`,
				at: `${origin}/api/v1/actors/{handle}/at?ts={iso8601}`,
				top: `${origin}/api/v1/actors/{handle}/top`,
				badge: `${origin}/api/v1/actors/{handle}/badge.svg`,
				collage: `${origin}/api/v1/actors/{handle}/collage.png`,
				rotation: `${origin}/users/{username}/rotation`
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
