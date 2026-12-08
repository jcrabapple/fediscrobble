import { desc, eq, sql } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db';
import { actors, releases, scrobbles } from '#lib/server/db/schema';
import { CORS_HEADERS, corsPreflight } from '#lib/server/public-api';
import {
	getStreamSubscriberCount,
	subscribePublicListens,
	type PublicListenEvent
} from '#lib/server/stream';

const MAX_SSE_SUBSCRIBERS = 200;

export const OPTIONS: RequestHandler = () => corsPreflight();

function formatSse(event: string, data: unknown): Uint8Array {
	return new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export const GET: RequestHandler = async ({ request, url }) => {
	if (getStreamSubscriberCount() >= MAX_SSE_SUBSCRIBERS) {
		return new Response('Too many concurrent stream connections', {
			status: 503,
			headers: CORS_HEADERS
		});
	}
	const replayParam = Number.parseInt(url.searchParams.get('replay') || '0', 10);
	const replayCount = Number.isFinite(replayParam) ? Math.min(10, Math.max(0, replayParam)) : 0;

	let initialEvents: PublicListenEvent[] = [];
	if (replayCount > 0) {
		const rows = await db
			.select({
				id: scrobbles.id,
				trackName: scrobbles.trackName,
				artistName: scrobbles.artistName,
				albumName: scrobbles.albumName,
				listenedAt: scrobbles.listenedAt,
				source: scrobbles.source,
				actorHandle: actors.handle,
				actorDisplayName: actors.displayName,
				actorUri: actors.uri,
				coverUrl: sql<string | null>`coalesce(${releases.customCoverUrl}, ${releases.coverUrl})`
			})
			.from(scrobbles)
			.innerJoin(actors, eq(scrobbles.actorId, actors.id))
			.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
			.where(eq(scrobbles.visibility, 'public'))
			.orderBy(desc(scrobbles.listenedAt))
			.limit(replayCount);

		initialEvents = rows.reverse().map((r) => ({
			id: r.id,
			track: r.trackName,
			artist: r.artistName,
			album: r.albumName,
			cover_url: r.coverUrl,
			listened_at: r.listenedAt.toISOString(),
			source: r.source,
			actor: {
				handle: r.actorHandle,
				display_name: r.actorDisplayName || r.actorHandle,
				uri: r.actorUri
			}
		}));
	}

	let unsubscribe: (() => void) | null = null;
	let heartbeat: ReturnType<typeof setInterval> | null = null;

	const cleanup = () => {
		if (heartbeat) {
			clearInterval(heartbeat);
			heartbeat = null;
		}
		if (unsubscribe) {
			unsubscribe();
			unsubscribe = null;
		}
	};

	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			const encoder = new TextEncoder();
			controller.enqueue(formatSse('hello', { service: 'fediscrobble', version: '1.0' }));

			for (const ev of initialEvents) {
				controller.enqueue(formatSse('listen', ev));
			}

			unsubscribe = subscribePublicListens((ev) => {
				try {
					controller.enqueue(formatSse('listen', ev));
				} catch {
					cleanup();
				}
			});

			heartbeat = setInterval(() => {
				try {
					controller.enqueue(encoder.encode(': heartbeat\n\n'));
				} catch {
					cleanup();
				}
			}, 25_000);
			heartbeat.unref();

			request.signal.addEventListener('abort', () => {
				cleanup();
				try {
					controller.close();
				} catch {
					// Already closed
				}
			});
		},
		cancel() {
			cleanup();
		}
	});

	return new Response(stream, {
		status: 200,
		headers: {
			...CORS_HEADERS,
			'Content-Type': 'text/event-stream; charset=utf-8',
			'Cache-Control': 'no-cache, no-transform',
			Connection: 'keep-alive',
			'X-Accel-Buffering': 'no'
		}
	});
};
