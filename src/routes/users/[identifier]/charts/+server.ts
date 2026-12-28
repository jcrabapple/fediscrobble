import { json } from '@sveltejs/kit';
import { eq, sql } from 'drizzle-orm';
import type { RequestHandler } from './$types';
import { db } from '#lib/server/db';
import { actors, localAccounts } from '#lib/server/db/schema';
import { parseStatsPeriod, type ProfileChartCategory } from '#lib/server/scrobble';
import { getProfileChartPageWithDeltas } from '#lib/server/reports';
import { getViewerFollowStatus } from '#lib/server/social';

function parseChartCategory(raw: string | null): ProfileChartCategory | null {
	if (raw === 'artists' || raw === 'albums' || raw === 'tracks') {
		return raw;
	}
	return null;
}

function parsePageParam(raw: string | null): number {
	if (!raw) return 1;
	const trimmed = raw.trim();
	if (!/^\d+$/.test(trimmed)) return 1;
	const parsed = Number.parseInt(trimmed, 10);
	return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : 1;
}

export const GET: RequestHandler = async ({ params, url, locals }) => {
	const category = parseChartCategory(url.searchParams.get('category'));
	if (!category) {
		return json(
			{ error: 'Invalid chart category. Expected artists, albums, or tracks.' },
			{ status: 400 }
		);
	}

	const lowerIdentifier = params.identifier.trim().toLowerCase();
	const [row] = await db
		.select({
			actorId: actors.id,
			username: localAccounts.username
		})
		.from(localAccounts)
		.innerJoin(actors, eq(localAccounts.actorId, actors.id))
		.where(sql`lower(${localAccounts.username}) = ${lowerIdentifier}`)
		.limit(1);

	if (!row) {
		return json({ error: 'Listener not found.' }, { status: 404 });
	}

	const isOwner = locals.user?.actor.id === row.actorId;
	const viewerFollow =
		locals.user && !isOwner ? await getViewerFollowStatus(locals.user.actor.id, row.actorId) : null;
	const canViewFollowersOnly = isOwner || viewerFollow?.state === 'accepted';

	const period = parseStatsPeriod(url.searchParams.get('period'));
	const page = parsePageParam(url.searchParams.get('page'));

	const includeDeltas = url.searchParams.get('include_deltas') === '1';
	const result = await getProfileChartPageWithDeltas(row.actorId, {
		category,
		period,
		page,
		includeFollowersOnly: canViewFollowersOnly,
		includeDeltas
	});

	return json(result, {
		headers: {
			'Cache-Control': canViewFollowersOnly ? 'private, no-store' : 'private, max-age=30'
		}
	});
};
