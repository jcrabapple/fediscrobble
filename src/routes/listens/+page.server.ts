import type { PageServerLoad } from './$types';
import { getGlobalListensPage } from '#lib/server/entities';
import { getPublicOrigin } from '#lib/server/federation';

function parseOptionalCursor(raw: string | null): number | null {
	if (!raw) return null;
	const trimmed = raw.trim();
	if (!/^\d+$/.test(trimmed)) return null;
	const n = Number.parseInt(trimmed, 10);
	return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export const load: PageServerLoad = async ({ url, locals }) => {
	const maxTs = parseOptionalCursor(url.searchParams.get('max_ts'));
	const minTs = parseOptionalCursor(url.searchParams.get('min_ts'));
	const actor = (url.searchParams.get('actor') ?? '').trim().slice(0, 200);
	const q = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
	const publicOrigin = getPublicOrigin(url.origin);

	const listensPage = await getGlobalListensPage({
		limit: 25,
		maxTs,
		minTs,
		actor: actor || null,
		q: q || null,
		origin: publicOrigin
	});

	return {
		page: listensPage,
		filters: {
			actor,
			q,
			hasActiveFilters: Boolean(actor || q)
		},
		publicOrigin,
		isSignedIn: Boolean(locals.user)
	};
};
