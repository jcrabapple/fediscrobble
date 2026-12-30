import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { resolveOptionalViewer, resolvePublicActor } from '#lib/server/public-api';
import { isAcceptedFollower } from '#lib/server/social';
import { getActorCalendarMonths } from '#lib/server/scrobble';
import {
	getActorReport,
	getReportWindowNavigation,
	parseTzOffsetMinutes
} from '#lib/server/reports';
import type { ReportActiveTarget } from '#lib/report-controls';

export async function _loadReportsPageData({
	identifier,
	request,
	url,
	locals
}: {
	identifier: string;
	request: Request;
	url: URL;
	locals: App.Locals;
}) {
	const resolved = await resolvePublicActor(identifier);
	if (!resolved) {
		error(404, 'Listener not found.');
	}

	const viewer = await resolveOptionalViewer(request, url, locals);
	const isOwner = Boolean(viewer && viewer.actor.id === resolved.actor.id);
	const includeFollowersOnly =
		isOwner || (await isAcceptedFollower(viewer?.actor.id ?? null, resolved.actor.id));

	const period = (url.searchParams.get('period') ?? 'week').trim();
	const ref = (url.searchParams.get('ref') ?? '').trim() || null;
	const hasExplicitTzOffset = url.searchParams.has('tz_offset');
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
	const navigation = getReportWindowNavigation(report.period, report.ref);
	const latestMonth = months[0] ?? null;
	const latestActive: ReportActiveTarget | null = latestMonth
		? report.period === 'year'
			? { period: 'year', ref: String(latestMonth.year) }
			: {
					period: 'month',
					ref: `${latestMonth.year}-${String(latestMonth.month).padStart(2, '0')}`
				}
		: null;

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
		years,
		navigation,
		latestActive,
		hasExplicitTzOffset,
		isYearInReviewRoute: false
	};
}

export const load: PageServerLoad = ({ params, request, url, locals }) =>
	_loadReportsPageData({ identifier: params.identifier, request, url, locals });
