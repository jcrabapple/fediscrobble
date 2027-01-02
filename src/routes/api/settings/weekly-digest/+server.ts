import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import type { CollageGridSize } from '#lib/server/collage';
import { updateWeeklyDigestPrefs } from '#lib/server/scheduler';

export const POST: RequestHandler = async ({ locals, request }) => {
	if (!locals.user) {
		error(401, 'Authentication required');
	}

	const body = (await request.json().catch(() => null)) as {
		enabled?: boolean;
		size?: number;
		showLabels?: boolean;
		postToMastodon?: boolean;
		mastodonMode?: string;
		dayOfWeekUtc?: number;
		hourUtc?: number;
	} | null;

	if (!body) {
		error(400, 'Invalid JSON body');
	}

	const size: CollageGridSize | undefined =
		body.size === 3 || body.size === 4 || body.size === 5 ? body.size : undefined;
	const mastodonMode =
		body.mastodonMode === 'boost' || body.mastodonMode === 'native' ? body.mastodonMode : undefined;

	const updated = await updateWeeklyDigestPrefs(locals.user.actor.id, {
		...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
		...(size ? { size } : {}),
		...(typeof body.showLabels === 'boolean' ? { showLabels: body.showLabels } : {}),
		...(typeof body.postToMastodon === 'boolean' ? { postToMastodon: body.postToMastodon } : {}),
		...(mastodonMode ? { mastodonMode } : {}),
		...(typeof body.dayOfWeekUtc === 'number' && body.dayOfWeekUtc >= 0 && body.dayOfWeekUtc <= 6
			? { dayOfWeekUtc: Math.floor(body.dayOfWeekUtc) }
			: {}),
		...(typeof body.hourUtc === 'number' && body.hourUtc >= 0 && body.hourUtc <= 23
			? { hourUtc: Math.floor(body.hourUtc) }
			: {})
	});

	return json({ weeklyDigest: updated });
};
