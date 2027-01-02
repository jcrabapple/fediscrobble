import { error, fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import {
	getTrackEntityInfo,
	parseEntityPeriod,
	parseEntityScope,
	safeDecodeParam
} from '#lib/server/entities';
import { getPublicOrigin } from '#lib/server/federation';
import { recordLbFeedback } from '#lib/server/listenbrainz';
import { getActiveObsessionForViewer } from '#lib/server/reports';
import type { ObsessionVisibility } from '#lib/obsession';

function parseVisibility(raw: string | null | undefined): ObsessionVisibility {
	if (raw === 'unlisted' || raw === 'followers') return raw;
	return 'public';
}

export const load: PageServerLoad = async ({ params, url, locals }) => {
	const period = parseEntityPeriod(url.searchParams.get('period'));
	const viewerActorId = locals.user?.actor.id ?? null;
	const scope = parseEntityScope(url.searchParams.get('scope'), viewerActorId);
	const publicOrigin = getPublicOrigin(url.origin);
	const entity = await getTrackEntityInfo(params.artist, params.track, {
		period,
		scope,
		recentLimit: 20,
		viewerActorId,
		origin: publicOrigin
	});

	if (!entity) {
		error(404, 'Track not found');
	}

	const viewerObsession = locals.user
		? getActiveObsessionForViewer(locals.user.actor.id, true)
		: null;

	return {
		entity,
		period,
		scope,
		publicOrigin,
		isSignedIn: Boolean(locals.user),
		viewerObsession,
		defaultVisibility: parseVisibility(locals.user?.account.defaultVisibility)
	};
};

export const actions: Actions = {
	toggleLove: async ({ params, request, locals }) => {
		if (!locals.user) {
			return fail(401, { error: 'Sign in to love tracks.' });
		}
		const formData = await request.formData();
		const scoreRaw = formData.get('score');
		const score = scoreRaw === '1' ? 1 : scoreRaw === '0' ? 0 : null;
		if (score === null) {
			return fail(400, { error: 'Invalid feedback score.' });
		}

		const artist = safeDecodeParam(params.artist);
		const track = safeDecodeParam(params.track);
		const info = await getTrackEntityInfo(artist, track, {
			viewerActorId: locals.user.actor.id
		});
		if (!info) {
			return fail(404, { error: 'Track not found.' });
		}

		await recordLbFeedback({
			actorId: locals.user.actor.id,
			recordingMbid: info.mbids.recording_mbid ?? null,
			recordingMsid: null,
			score,
			trackMetadata: {
				artist_name: info.artist,
				track_name: info.track ?? track,
				release_name: info.album ?? null,
				additional_info: {
					duration_ms: info.duration_ms ?? null,
					release_mbid: info.mbids.release_mbid ?? null
				}
			}
		});

		return { ok: true, loved: score === 1 };
	}
};
