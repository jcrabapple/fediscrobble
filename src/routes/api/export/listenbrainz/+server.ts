import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { PRIVATE_NO_STORE } from '#lib/server/mobile';
import {
	ListenBrainzExportAuthError,
	ListenBrainzExportRateLimitError,
	pushListenBrainzExportBatch
} from '#lib/server/portability';

export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	let body: {
		token?: unknown;
		serverUrl?: unknown;
		includeFollowersOnly?: unknown;
		offset?: unknown;
		batchSize?: unknown;
	};
	try {
		body = (await request.json()) as typeof body;
	} catch {
		return json({ error: 'Invalid JSON request body' }, { status: 400, headers: PRIVATE_NO_STORE });
	}

	const token = typeof body.token === 'string' ? body.token.trim() : '';
	if (!token) {
		return json(
			{ error: 'ListenBrainz user token is required' },
			{ status: 400, headers: PRIVATE_NO_STORE }
		);
	}

	const serverUrl = typeof body.serverUrl === 'string' ? body.serverUrl.trim() : undefined;
	const includeFollowersOnly = Boolean(body.includeFollowersOnly);
	const offset =
		typeof body.offset === 'number' && Number.isFinite(body.offset) && body.offset >= 0
			? Math.floor(body.offset)
			: 0;
	const batchSize =
		typeof body.batchSize === 'number' && Number.isFinite(body.batchSize) && body.batchSize >= 1
			? Math.floor(body.batchSize)
			: undefined;

	try {
		const result = await pushListenBrainzExportBatch({
			actorId: locals.user.actor.id,
			token,
			serverUrl,
			includeFollowersOnly,
			offset,
			batchSize
		});

		return json(
			{
				status: 'ok',
				...result
			},
			{ status: 200, headers: PRIVATE_NO_STORE }
		);
	} catch (err) {
		if (err instanceof ListenBrainzExportAuthError) {
			return json({ error: err.message }, { status: 401, headers: PRIVATE_NO_STORE });
		}
		if (err instanceof ListenBrainzExportRateLimitError) {
			return json(
				{ error: err.message, retryAfterSeconds: err.retryAfterSeconds },
				{
					status: 429,
					headers: {
						...PRIVATE_NO_STORE,
						'Retry-After': String(err.retryAfterSeconds)
					}
				}
			);
		}
		const message = err instanceof Error ? err.message : 'Failed to push listens to ListenBrainz';
		const isValidationErr =
			message.includes('Invalid ') ||
			message.includes('must use http or https') ||
			message.includes('not allowed') ||
			message.includes('must not include');
		return json(
			{ error: message },
			{ status: isValidationErr ? 400 : 502, headers: PRIVATE_NO_STORE }
		);
	}
};
