import type { RequestHandler } from './$types';
import { handleAudioscrobblerRequest } from '#lib/server/audioscrobbler';

export const trailingSlash = 'ignore';

async function collectParams(request: Request, url: URL): Promise<URLSearchParams> {
	const merged = new URLSearchParams(url.searchParams);
	if (request.method === 'POST') {
		const contentType = request.headers.get('content-type') || '';
		if (
			contentType.includes('application/x-www-form-urlencoded') ||
			contentType.includes('text/plain')
		) {
			const bodyText = await request.text();
			const formParams = new URLSearchParams(bodyText);
			for (const [k, v] of formParams.entries()) {
				merged.set(k, v);
			}
		} else if (contentType.includes('multipart/form-data')) {
			const fd = await request.formData();
			for (const [k, v] of fd.entries()) {
				if (typeof v === 'string') merged.set(k, v);
			}
		} else if (contentType.includes('application/json')) {
			const obj = (await request.json().catch(() => null)) as Record<string, unknown> | null;
			if (obj && typeof obj === 'object') {
				for (const [k, v] of Object.entries(obj)) {
					if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
						merged.set(k, String(v));
					}
				}
			}
		} else {
			const bodyText = await request.text().catch(() => '');
			if (bodyText.includes('=')) {
				const formParams = new URLSearchParams(bodyText);
				for (const [k, v] of formParams.entries()) {
					merged.set(k, v);
				}
			}
		}
	}
	return merged;
}

export const GET: RequestHandler = async ({ request, url }) => {
	const params = await collectParams(request, url);
	return handleAudioscrobblerRequest(params);
};

export const POST: RequestHandler = async ({ request, url }) => {
	const params = await collectParams(request, url);
	return handleAudioscrobblerRequest(params);
};
