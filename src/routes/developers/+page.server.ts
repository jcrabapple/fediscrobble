import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ url }) => {
	const origin = (process.env.PUBLIC_ORIGIN?.trim() || url.origin).replace(/\/+$/, '');
	return { origin };
};
