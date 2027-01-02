import type { RequestHandler } from './$types';
import {
	LFM_CORS_HEADERS,
	handleAudioscrobblerRequest,
	lfmErrorResponse
} from '#lib/server/audioscrobbler';

export const trailingSlash = 'ignore';

export const OPTIONS: RequestHandler = () =>
	new Response(null, { status: 204, headers: LFM_CORS_HEADERS });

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
	const method = (params.get('method') || '').trim().toLowerCase();
	const asJson = (params.get('format') || '').trim().toLowerCase() === 'json';
	// Read-only *.get* methods (except auth.get*) are allowed over GET; writes stay POST-only
	const isReadOnly = method.includes('.get') && !method.startsWith('auth.');
	if (method && !isReadOnly) {
		return lfmErrorResponse(6, 'Write and auth methods require HTTP POST', asJson, 405);
	}
	return handleAudioscrobblerRequest(params);
};

export const POST: RequestHandler = async ({ request, url }) => {
	const params = await collectParams(request, url);
	const res = await handleAudioscrobblerRequest(params);
	if (params.has('sk')) {
		const headers = new Headers(res.headers);
		headers.set('Cache-Control', 'private, no-store');
		headers.set('Vary', 'Authorization');
		return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
	}
	return res;
};
