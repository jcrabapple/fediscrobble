import { eq } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db';
import { collageSnapshots } from '#lib/server/db/schema';
import { CORS_HEADERS, corsPreflight } from '#lib/server/public-api';

export const OPTIONS: RequestHandler = () => corsPreflight();

export const GET: RequestHandler = async ({ params }) => {
	const id = params.id.replace(/\.png$/i, '');
	if (!id || id.length > 64) {
		return new Response('Snapshot not found', { status: 404, headers: CORS_HEADERS });
	}

	const [row] = await db
		.select({ png: collageSnapshots.png, altText: collageSnapshots.altText })
		.from(collageSnapshots)
		.where(eq(collageSnapshots.id, id))
		.limit(1);

	if (!row) {
		return new Response('Snapshot not found', { status: 404, headers: CORS_HEADERS });
	}

	const safeAltHeader = row.altText
		.normalize('NFKD')
		.replace(/[\r\n]+/g, ' ')
		.replace(/[^\x20-\x7e]/g, '')
		.trim()
		.slice(0, 1000);

	return new Response(new Uint8Array(row.png), {
		status: 200,
		headers: {
			...CORS_HEADERS,
			'Content-Type': 'image/png',
			'X-Alt-Text': safeAltHeader,
			'Cache-Control': 'public, max-age=31536000, immutable'
		}
	});
};
