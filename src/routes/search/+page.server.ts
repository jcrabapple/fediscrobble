import type { PageServerLoad } from './$types';
import {
	searchAll,
	type SearchResultsDto,
	type SearchScope,
	type SearchType
} from '#lib/server/entities';

const VALID_TYPES = new Set<SearchType>(['all', 'actors', 'artists', 'albums', 'tracks', 'tags']);

export const load: PageServerLoad = async ({ url, locals }) => {
	const q = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
	const rawType = (url.searchParams.get('type') ?? 'all').trim() as SearchType;
	const type: SearchType = VALID_TYPES.has(rawType) ? rawType : 'all';
	const requestedScope: SearchScope = url.searchParams.get('scope') === 'me' ? 'me' : 'global';
	const isSignedIn = Boolean(locals.user);
	const scope: SearchScope = requestedScope === 'me' && isSignedIn ? 'me' : 'global';
	const authRequiredNotice = requestedScope === 'me' && !isSignedIn;

	let results: SearchResultsDto | null = null;
	if (q) {
		results = await searchAll({
			query: q,
			type,
			scope,
			limit: type === 'all' ? 10 : 25,
			viewerActorId: locals.user?.actor.id ?? null
		});
	}

	return {
		q,
		type,
		scope,
		isSignedIn,
		authRequiredNotice,
		results
	};
};
