import type { RequestHandler } from './$types';
import sdkSource from '../../../../packages/fediscrobble-pill/dist/fediscrobble-pill.js?raw';
import { CORS_HEADERS, corsPreflight } from '#lib/server/public-api';

export const OPTIONS: RequestHandler = () => corsPreflight();

export const GET: RequestHandler = () =>
	new Response(sdkSource, {
		headers: {
			...CORS_HEADERS,
			'Content-Type': 'text/javascript; charset=utf-8',
			'Cross-Origin-Resource-Policy': 'cross-origin',
			'Cache-Control': 'public, max-age=3600'
		}
	});
