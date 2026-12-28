import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { resolveOptionalViewer, resolvePublicActor } from '#lib/server/public-api';
import { isAcceptedFollower } from '#lib/server/social';
import { getActorCalendarMonths } from '#lib/server/scrobble';
import { getActorReport, parseTzOffsetMinutes } from '#lib/server/reports';

export const load: PageServerLoad = async ({ params, request, url, locals }) => {
	const resolved = await resolvePublicActor(params.identifier);
	if (!resolved) {
		error(404, 'Listener not found.');
	}

	const viewer = await resolveOptionalViewer(request, url, locals);
	const isOwner = Boolean(viewer && viewer.actor.id === resolved.actor.id);
	const includeFollowersOnly =
		isOwner || (await isAcceptedFollower(viewer?.actor.id ?? null, resolved.actor.id));

	const period = (url.searchParams.get('period') ?? 'week').trim();
	const ref = (url.searchParams.get('ref') ?? '').trim() || null;
	const tzOffsetMinutes = parseTzOffsetMinutes(url.searchParams.get('tz_offset'));

	const [report, months] = await Promise.all([
		getActorReport(resolved.actor.id, {
			period,
			ref,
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
