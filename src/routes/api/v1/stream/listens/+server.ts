import { and, asc, desc, eq, gt, or } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db';
import { actors, releases, scrobbles } from '#lib/server/db/schema';
import { CORS_HEADERS, corsPreflight } from '#lib/server/public-api';
import {
	getStreamSubscriberCount,
	registerStreamCloser,
	subscribePublicListens,
	type PublicListenEvent
} from '#lib/server/stream';

const MAX_SSE_SUBSCRIBERS = 200;
const MAX_SSE_PER_IP = 10;
const MAX_SSE_LIFETIME_MS = 30 * 60 * 1000;
const sseConnectionsByIp = new Map<string, number>();

export const OPTIONS: RequestHandler = () => corsPreflight();

function formatSse(event: string, data: unknown, id?: string): Uint8Array {
	const idLine = id ? `id: ${id}\n` : '';
	return new TextEncoder().encode(`${idLine}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export const GET: RequestHandler = async ({ request, url, getClientAddress }) => {
	if (getStreamSubscriberCount() >= MAX_SSE_SUBSCRIBERS) {
		return new Response('Too many concurrent stream connections', {
			status: 503,
			headers: CORS_HEADERS
		});
	}

	let clientIp = 'unknown';
	try {
		clientIp = getClientAddress?.() || 'unknown';
	} catch {
		clientIp = 'unknown';
	}
	const currentIpCount = sseConnectionsByIp.get(clientIp) ?? 0;
	if (clientIp !== 'unknown' && currentIpCount >= MAX_SSE_PER_IP) {
		return new Response('Too many concurrent stream connections from this client', {
			status: 429,
			headers: CORS_HEADERS
		});
	}
	const lastEventId = (request.headers.get('last-event-id') || '').trim();
	const replayParam = Number.parseInt(url.searchParams.get('replay') || '0', 10);
	const replayCount = Number.isFinite(replayParam) ? Math.min(10, Math.max(0, replayParam)) : 0;

	let initialEvents: PublicListenEvent[] = [];
	if (lastEventId) {
		const [anchor] = await db
			.select({ listenedAt: scrobbles.listenedAt })
			.from(scrobbles)
			.where(and(eq(scrobbles.id, lastEventId), eq(scrobbles.visibility, 'public')))
			.limit(1);
		if (anchor) {
			const missedRows = await db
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
					coverUrl: releases.coverUrl
				})
				.from(scrobbles)
				.innerJoin(actors, eq(scrobbles.actorId, actors.id))
				.leftJoin(releases, eq(scrobbles.releaseId, releases.id))
				.where(
					and(
						eq(scrobbles.visibility, 'public'),
						or(
							gt(scrobbles.listenedAt, anchor.listenedAt),
							and(eq(scrobbles.listenedAt, anchor.listenedAt), gt(scrobbles.id, lastEventId))
						)
					)
				)
				.orderBy(asc(scrobbles.listenedAt), asc(scrobbles.id))
				.limit(10);
			initialEvents = missedRows.map((r) => ({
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
	} else if (replayCount > 0) {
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
				coverUrl: releases.coverUrl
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
	let unregisterCloser: (() => void) | null = null;
	let heartbeat: ReturnType<typeof setInterval> | null = null;
	let lifetimeTimer: ReturnType<typeof setTimeout> | null = null;
	let onAbort: (() => void) | null = null;
	let trackedIpSlot = false;
	let cleanedUp = false;

	const cleanup = () => {
		if (cleanedUp) return;
		cleanedUp = true;
		if (onAbort) {
			request.signal.removeEventListener('abort', onAbort);
			onAbort = null;
		}
		if (unregisterCloser) {
			unregisterCloser();
			unregisterCloser = null;
		}
		if (lifetimeTimer) {
			clearTimeout(lifetimeTimer);
			lifetimeTimer = null;
		}
		if (heartbeat) {
			clearInterval(heartbeat);
			heartbeat = null;
		}
		if (unsubscribe) {
			unsubscribe();
			unsubscribe = null;
		}
		if (trackedIpSlot && clientIp !== 'unknown') {
			trackedIpSlot = false;
			const next = (sseConnectionsByIp.get(clientIp) ?? 1) - 1;
			if (next <= 0) sseConnectionsByIp.delete(clientIp);
			else sseConnectionsByIp.set(clientIp, next);
		}
	};

	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			if (request.signal.aborted) {
				try {
					controller.close();
				} catch {
					// Already closed
				}
				return;
			}
			const closeStream = () => {
				cleanup();
				try {
					controller.close();
				} catch {
					// Already closed
				}
			};
			if (clientIp !== 'unknown') {
				sseConnectionsByIp.set(clientIp, (sseConnectionsByIp.get(clientIp) ?? 0) + 1);
				trackedIpSlot = true;
			}
			unregisterCloser = registerStreamCloser(closeStream);

			const encoder = new TextEncoder();
			controller.enqueue(formatSse('hello', { service: 'fediscrobble', version: '1.0' }));

			for (const ev of initialEvents) {
				controller.enqueue(formatSse('listen', ev, ev.id));
			}

			unsubscribe = subscribePublicListens((ev) => {
				try {
					controller.enqueue(formatSse('listen', ev, ev.id));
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

			lifetimeTimer = setTimeout(closeStream, MAX_SSE_LIFETIME_MS);
			lifetimeTimer.unref();

			onAbort = closeStream;
			request.signal.addEventListener('abort', onAbort, { once: true });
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
