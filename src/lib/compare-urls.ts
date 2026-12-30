export type ComparePeriod = '30d' | 'all';

export function buildCompareQuery(params: { a: string; b: string; period: ComparePeriod }): string {
	const search = new URLSearchParams();
	search.set('a', params.a);
	search.set('b', params.b);
	search.set('period', params.period);
	return search.toString();
}

export function compareHref(
	params: { a: string; b: string; period: ComparePeriod },
	basePath = '/compare'
): string {
	return `${basePath}?${buildCompareQuery(params)}`;
}

export function isActiveNeighbor(
	handleB: string | null | undefined,
	neighbor: { username: string | null; handle: string }
): boolean {
	const normalizedB = handleB?.trim().toLowerCase() ?? '';
	if (!normalizedB) return false;

	const strippedB = normalizedB.replace(/^@/, '');
	const normalizedHandle = neighbor.handle.trim().toLowerCase();
	if (normalizedB === normalizedHandle || strippedB === normalizedHandle.replace(/^@/, '')) {
		return true;
	}

	const normalizedUsername = neighbor.username?.trim().toLowerCase() ?? '';
	if (
		normalizedUsername &&
		(normalizedB === normalizedUsername || strippedB === normalizedUsername)
	) {
		return true;
	}

	return false;
}
