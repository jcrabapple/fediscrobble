import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	isStreamingProvider,
	listActorStreamingMirrors,
	StreamingRateLimitError,
	syncActorStreamingMirror,
	type StreamingSyncResult
} from '#lib/server/streaming';

export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const body = (await request.json().catch(() => null)) as { provider?: unknown } | null;
	const rawProvider = body?.provider;

	if (rawProvider !== undefined && rawProvider !== null && !isStreamingProvider(rawProvider)) {
		error(400, 'Provider must be one of: spotify, lastfm, listenbrainz');
	}

	try {
		if (isStreamingProvider(rawProvider)) {
			const result = await syncActorStreamingMirror(locals.user.actor.id, rawProvider, {
				manual: true
			});
			return json({ status: 'ok', result }, { headers: { 'Cache-Control': 'private, no-store' } });
		}

		const configured = await listActorStreamingMirrors(locals.user.actor.id);
		const enabledMirrors = configured.filter((m) => m.enabled);
		const results: StreamingSyncResult[] = [];
		const errors: Array<{ provider: string; message: string }> = [];

		for (const mirror of enabledMirrors) {
			try {
				const res = await syncActorStreamingMirror(locals.user.actor.id, mirror.provider, {
					manual: true
				});
				results.push(res);
			} catch (err) {
				errors.push({
					provider: mirror.provider,
					message: err instanceof Error ? err.message : 'Sync failed'
				});
			}
		}

		return json(
			{ status: 'ok', results, errors },
			{ headers: { 'Cache-Control': 'private, no-store' } }
		);
	} catch (err) {
		if (err instanceof StreamingRateLimitError) {
			return json(
				{ message: err.message, retryAfterSeconds: err.retryAfterSeconds },
				{
					status: 429,
					headers: {
						'Retry-After': String(err.retryAfterSeconds),
						'Cache-Control': 'private, no-store'
					}
				}
			);
		}
		error(400, err instanceof Error ? err.message : 'Streaming sync failed');
	}
};
