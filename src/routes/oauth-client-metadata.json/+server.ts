import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { buildAtProtoClientMetadata, isAtProtoOAuthEnabled } from '#lib/server/atproto-oauth';
import { getPublicOrigin } from '#lib/server/url';

export const GET: RequestHandler = ({ url }) => {
	const publicOrigin = getPublicOrigin(url.origin);
	if (!isAtProtoOAuthEnabled(publicOrigin)) {
		return json(
			{
				error: 'ATProto OAuth requires a public HTTPS origin'
			},
			{
				status: 404,
				headers: { 'Cache-Control': 'no-store' }
			}
		);
	}

	const metadata = buildAtProtoClientMetadata(publicOrigin);
	return json(metadata, {
		headers: {
			'Cache-Control': 'public, max-age=300'
		}
	});
};
