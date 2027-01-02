import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getPublicOrigin } from '#lib/server/federation';
import { CORS_HEADERS, corsPreflight } from '#lib/server/public-api';

export const OPTIONS: RequestHandler = () => corsPreflight();

export const GET: RequestHandler = ({ url }) => {
	const origin = getPublicOrigin(url.origin);
	return json(
		{
			version: '1.0',
			software: 'fediscrobble',
			endpoint: origin,
			listenbrainz_api: origin,
			audioscrobbler_api: `${origin}/2.0/`,
			mobile_auth: `${origin}/auth/mobile`,
			mobile_api: `${origin}/api/v1/mobile`,
			stream: `${origin}/api/v1/stream/listens`,
			listens: `${origin}/api/v1/listens`,
			leaderboard: `${origin}/api/v1/leaderboard?period={today|week|month|all_time}`,
			search: `${origin}/api/v1/search?q={query}&type={all|actors|artists|albums|tracks|tags}`,
			entities: {
				artist: `${origin}/api/v1/entities/artist/{artist}`,
				album: `${origin}/api/v1/entities/album/{artist}/{album}`,
				track: `${origin}/api/v1/entities/track/{artist}/{track}`
			},
			taste_compare: `${origin}/api/v1/taste/compare?a={handleA}&b={handleB}`,
			tags: {
				global_cloud: `${origin}/api/v1/tags`,
				tag_detail: `${origin}/api/v1/tags/{tag}`,
				actor_tags: `${origin}/api/v1/actors/{handle}/tags`,
				personal_tags: `${origin}/api/tags`
			},
			musicbrainz: {
				search: `${origin}/api/v1/musicbrainz/search?type={recording|release|release-group|artist}&q={query}`,
				lookup: `${origin}/api/v1/musicbrainz/lookup?mbid={uuid}|isrc={code}|url={musicbrainz_url}`
			},
			edit_rules: `${origin}/api/edit-rules`,
			reports: {
				charts: `${origin}/api/v1/actors/{handle}/charts?category={artists|albums|tracks}&period={7d|30d|90d|180d|1y|all}`,
				activity: `${origin}/api/v1/actors/{handle}/activity?period={7d|30d|90d|180d|1y|all}`,
				report: `${origin}/api/v1/actors/{handle}/report?period={week|month|year}`,
				neighbors: `${origin}/api/v1/actors/{handle}/neighbors`
			},
			obsession: `${origin}/api/obsession`,
			actors: {
				now_playing: `${origin}/api/v1/actors/{handle}/now-playing`,
				at: `${origin}/api/v1/actors/{handle}/at?ts={iso8601}`,
				top: `${origin}/api/v1/actors/{handle}/top`,
				badge: `${origin}/api/v1/actors/{handle}/badge.svg`,
				collage: `${origin}/api/v1/actors/{handle}/collage.png`,
				rotation: `${origin}/users/{username}/rotation`
			}
		},
		{
			headers: {
				...CORS_HEADERS,
				'Cache-Control': 'public, max-age=300'
			}
		}
	);
};
