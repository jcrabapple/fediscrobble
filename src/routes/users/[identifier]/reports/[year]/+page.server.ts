import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { resolveOptionalViewer, resolvePublicActor } from '#lib/server/public-api';
import { isAcceptedFollower } from '#lib/server/social';
import { getActorCalendarMonths } from '#lib/server/scrobble';
import { getActorReport, parseTzOffsetMinutes } from '#lib/server/reports';

export const load: PageServerLoad = async ({ params, request, url, locals }) => {
	if (!/^\d{4}$/.test(params.year)) {
		error(404, 'Report not found.');
	}

	const resolved = await resolvePublicActor(params.identifier);
	if (!resolved) {
		error(404, 'Listener not found.');
	}

	const viewer = await resolveOptionalViewer(request, url, locals);
	const isOwner = Boolean(viewer && viewer.actor.id === resolved.actor.id);
	const includeFollowersOnly =
		isOwner || (await isAcceptedFollower(viewer?.actor.id ?? null, resolved.actor.id));

	const tzOffsetMinutes = parseTzOffsetMinutes(url.searchParams.get('tz_offset'));

	const [report, months] = await Promise.all([
		getActorReport(resolved.actor.id, {
			period: 'year',
			ref: params.year,
			tzOffsetMinutes,
			includeFollowersOnly
		}),
		getActorCalendarMonths(resolved.actor.id, includeFollowersOnly)
	]);

	const years = [...new Set(months.map((m) => m.year))].sort((a, b) => b - a);

	return {
		profile: {
			username: resolved.username,
			handle: resolved.actor.handle,
			displayName: resolved.actor.displayName || resolved.actor.handle,
			avatarUrl: resolved.actor.avatarUrl
		},
		isOwner,
		includeFollowersOnly,
		report,
		years
	};
};
