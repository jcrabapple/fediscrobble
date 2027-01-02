import { building } from '$app/env';
import { json } from '@sveltejs/kit';
import { sequence } from '@sveltejs/kit/hooks';
import { eq } from 'drizzle-orm';
import { closeDatabases, db } from '#lib/server/db';
import { actors, localAccounts } from '#lib/server/db/schema';
import { federation, getPublicOrigin } from '#lib/server/federation';
import '#lib/server/atproto';
import { getSessionUser } from '#lib/server/auth';
import { PRIVATE_NO_STORE } from '#lib/server/mobile';
import { backfillNormalizedArtistKeys, runNormalizationV2Backfill } from '#lib/server/scrobble';
import { startWeeklyDigestScheduler, stopWeeklyDigestScheduler } from '#lib/server/scheduler';
import { closeAllPublicStreams } from '#lib/server/stream';

const isBuildOrTest =
	building ||
	Boolean(process.env.VITEST) ||
	process.env.npm_lifecycle_event === 'build' ||
	process.env.npm_lifecycle_event === 'check';

function reconcileLocalActorsOrigin() {
	try {
		const publicOrigin = getPublicOrigin();
		const localDomain = new URL(publicOrigin).host;
		const rows = db
			.select({
				actorId: localAccounts.actorId,
				username: localAccounts.username,
				uri: actors.uri,
				handle: actors.handle
			})
			.from(localAccounts)
			.innerJoin(actors, eq(localAccounts.actorId, actors.id))
			.all();

		for (const row of rows) {
			const expectedUri = `${publicOrigin}/users/${encodeURIComponent(row.username)}`;
			const expectedHandle = `@${row.username}@${localDomain}`;
			if (row.uri !== expectedUri || row.handle !== expectedHandle) {
				db.update(actors)
					.set({
						uri: expectedUri,
						handle: expectedHandle,
						inboxUri: `${expectedUri}/inbox`,
						sharedInboxUri: `${publicOrigin}/inbox`,
						updatedAt: new Date()
					})
					.where(eq(actors.id, row.actorId))
					.run();
			}
		}
	} catch {
		// Schema may not be pushed yet during initial CLI setup
	}
}

const FEDIFY_QUEUE_KEY = '__fediscrobbleFederationQueueStarted' as const;
const FEDIFY_QUEUE_ABORT_KEY = '__fediscrobbleFederationQueueAbort' as const;
const SHUTDOWN_HOOKS_KEY = '__fediscrobbleShutdownHooksRegistered' as const;

type GlobalWithRuntime = typeof globalThis & {
	[FEDIFY_QUEUE_KEY]?: boolean;
	[FEDIFY_QUEUE_ABORT_KEY]?: AbortController;
	[SHUTDOWN_HOOKS_KEY]?: boolean;
};

if (!isBuildOrTest) {
	reconcileLocalActorsOrigin();
	try {
		backfillNormalizedArtistKeys();
		runNormalizationV2Backfill();
	} catch {
		// Schema may not be pushed yet during initial CLI setup
	}
	startWeeklyDigestScheduler();
	const g = globalThis as GlobalWithRuntime;
	const queueAbort = g[FEDIFY_QUEUE_ABORT_KEY] ?? new AbortController();
	g[FEDIFY_QUEUE_ABORT_KEY] = queueAbort;

	if (process.env.FEDISCROBBLE_DISABLE_FEDERATION !== '1' && !g[FEDIFY_QUEUE_KEY]) {
		g[FEDIFY_QUEUE_KEY] = true;
		void federation.startQueue(undefined, { signal: queueAbort.signal }).catch((err) => {
			if (!queueAbort.signal.aborted) {
				console.error('[federation] queue worker error:', err);
			}
		});
	}

	if (!g[SHUTDOWN_HOOKS_KEY]) {
		g[SHUTDOWN_HOOKS_KEY] = true;
		const beginShutdown = () => {
			closeAllPublicStreams();
			queueAbort.abort();
		};
		process.once('SIGTERM', beginShutdown);
		process.once('SIGINT', beginShutdown);
		process.once('sveltekit:shutdown', () => {
			closeAllPublicStreams();
			queueAbort.abort();
			stopWeeklyDigestScheduler();
			closeDatabases();
		});
	}
}

type HookHandle = Parameters<typeof sequence>[number];

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function isMobileApiPath(pathname: string): boolean {
	return pathname === '/api/v1/mobile' || pathname.startsWith('/api/v1/mobile/');
}

function isCsrfExemptPath(pathname: string, request: Request): boolean {
	// Token / session-key / HTTP-signature / public read-only endpoints that never use fs_session cookies
	if (
		pathname.startsWith('/1/') ||
		isMobileApiPath(pathname) ||
		pathname === '/2.0' ||
		pathname === '/2.0/' ||
		pathname === '/api/webhooks/plex' ||
		pathname === '/api/webhooks/plex/' ||
		/^\/api\/v1\/actors\/[^/]+\/at\/?$/.test(pathname) ||
		pathname === '/inbox' ||
		pathname === '/inbox/' ||
		/^\/users\/[^/]+\/inbox\/?$/.test(pathname)
	) {
		return true;
	}
	// Bearer-authenticated external cron trigger
	if (pathname === '/api/cron/weekly-digest') {
		const auth = request.headers.get('authorization') ?? '';
		if (auth.startsWith('Bearer ')) return true;
	}
	return false;
}

function safeDecode(raw: string): string {
	try {
		return decodeURIComponent(raw);
	} catch {
		return raw;
	}
}

export const preFedifyHandle: HookHandle = async ({ event, resolve }) => {
	const { pathname } = event.url;

	// Redirect ActivityPub JSON-LD lookups on short /@username and /@username/listens/id URLs to canonical /users/...
	if (event.request.method === 'GET' || event.request.method === 'HEAD') {
		const accept = event.request.headers.get('accept') ?? '';
		if (accept.includes('application/activity+json') || accept.includes('application/ld+json')) {
			const shortListenMatch = pathname.match(/^\/@([^/?#]+)\/listens\/([^/?#]+)\/?$/);
			if (shortListenMatch?.[1] && shortListenMatch[2]) {
				return new Response(null, {
					status: 307,
					headers: {
						Location: `${getPublicOrigin(event.url.origin)}/users/${encodeURIComponent(safeDecode(shortListenMatch[1]))}/listens/${encodeURIComponent(safeDecode(shortListenMatch[2]))}`
					}
				});
			}

			const shortMatch = pathname.match(/^\/@([^/?#]+)\/?$/);
			if (shortMatch?.[1]) {
				return new Response(null, {
					status: 307,
					headers: {
						Location: `${getPublicOrigin(event.url.origin)}/users/${encodeURIComponent(safeDecode(shortMatch[1]))}`
					}
				});
			}
		}
	}

	// Route-aware CSRF Origin verification for all browser/cookie state-mutating endpoints
	if (MUTATING_METHODS.has(event.request.method) && !isCsrfExemptPath(pathname, event.request)) {
		const reqOrigin = event.request.headers.get('origin');
		const publicOrigin = getPublicOrigin(event.url.origin);
		if (!reqOrigin || (reqOrigin !== publicOrigin && reqOrigin !== event.url.origin)) {
			return new Response('Cross-site request forbidden', { status: 403 });
		}
	}

	const response = await resolve(event);
	if (!response.headers.has('x-content-type-options')) {
		response.headers.set('x-content-type-options', 'nosniff');
	}
	if (!response.headers.has('referrer-policy')) {
		response.headers.set('referrer-policy', 'strict-origin-when-cross-origin');
	}
	if (!response.headers.has('x-frame-options')) {
		response.headers.set('x-frame-options', 'SAMEORIGIN');
	}
	if (pathname.startsWith('/1/') || pathname === '/2.0' || pathname === '/2.0/') {
		const hasAuth =
			Boolean(event.request.headers.get('authorization')) ||
			event.url.searchParams.has('token') ||
			event.url.searchParams.has('sk');
		if (hasAuth) {
			response.headers.set('cache-control', PRIVATE_NO_STORE['Cache-Control']);
		}
		const existingVary = response.headers.get('vary');
		if (!existingVary) {
			response.headers.set('vary', 'Authorization');
		} else if (
			!existingVary
				.split(',')
				.map((v) => v.trim().toLowerCase())
				.includes('authorization')
		) {
			response.headers.set('vary', `${existingVary}, Authorization`);
		}
	}
	if (!response.headers.has('content-security-policy')) {
		const contentType = response.headers.get('content-type') ?? '';
		if (contentType.includes('text/html')) {
			const formActions = pathname.startsWith('/auth/mobile')
				? "form-action 'self' https: http://127.0.0.1:* fediscrobble:"
				: "form-action 'self' https:";
			response.headers.set(
				'content-security-policy',
				`default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; font-src 'self' data:; connect-src 'self' https:; frame-ancestors 'self'; base-uri 'self'; ${formActions}`
			);
		}
	}
	return response;
};

const sessionHandle: HookHandle = async ({ event, resolve }) => {
	event.locals.user = await getSessionUser(event.cookies);
	return resolve(event);
};

function parseAcceptQ(params: string[]): number {
	for (const rawParam of params) {
		const eqIdx = rawParam.indexOf('=');
		if (eqIdx === -1) continue;
		const key = rawParam.slice(0, eqIdx).trim().toLowerCase();
		if (key !== 'q') continue;
		const val = rawParam.slice(eqIdx + 1).trim();
		if (!/^(?:0(?:\.\d{1,3})?|1(?:\.0{1,3})?)$/.test(val)) {
			return 0;
		}
		return Number(val);
	}
	return 1;
}

export function acceptsHtmlResponse(request: Request): boolean {
	const rawAccept = request.headers.get('accept');
	if (!rawAccept || !rawAccept.trim()) {
		return true;
	}

	let htmlQ: number | null = null;
	let xhtmlQ: number | null = null;
	let textWildcardQ: number | null = null;
	let anyWildcardQ: number | null = null;

	for (const entry of rawAccept.split(',')) {
		const parts = entry.split(';');
		const mediaType = (parts[0] ?? '').trim().toLowerCase();
		if (!mediaType) continue;
		const q = parseAcceptQ(parts.slice(1));

		if (mediaType === 'text/html') {
			htmlQ = htmlQ === null ? q : Math.max(htmlQ, q);
		} else if (mediaType === 'application/xhtml+xml') {
			xhtmlQ = xhtmlQ === null ? q : Math.max(xhtmlQ, q);
		} else if (mediaType === 'text/*') {
			textWildcardQ = textWildcardQ === null ? q : Math.max(textWildcardQ, q);
		} else if (mediaType === '*/*') {
			anyWildcardQ = anyWildcardQ === null ? q : Math.max(anyWildcardQ, q);
		}
	}

	// RFC 9110 §12.5.1 specificity: exact media type > type/* > */*
	if (xhtmlQ !== null && xhtmlQ > 0) return true;
	if (htmlQ !== null) return htmlQ > 0;
	if (textWildcardQ !== null) return textWildcardQ > 0;
	if (anyWildcardQ !== null) return anyWildcardQ > 0;
	return false;
}

const rawFedifyHandle: HookHandle = async ({ event, resolve }) => {
	return federation.fetch(event.request, {
		contextData: undefined,
		async onNotFound() {
			return await resolve(event);
		},
		async onNotAcceptable(request) {
			const res = await resolve(event);
			if (res.status !== 404) return res;
			if (acceptsHtmlResponse(request)) {
				const headers = new Headers(res.headers);
				const existingVary = headers.get('vary');
				if (!existingVary) {
					headers.set('Vary', 'Accept');
				} else if (
					!existingVary
						.split(',')
						.map((v) => v.trim().toLowerCase())
						.includes('accept')
				) {
					headers.set('Vary', `${existingVary}, Accept`);
				}
				return new Response(res.body, {
					status: res.status,
					statusText: res.statusText,
					headers
				});
			}
			return new Response('Not acceptable', {
				status: 406,
				headers: {
					'Content-Type': 'text/plain',
					Vary: 'Accept'
				}
			});
		}
	});
};

export const guardedFedifyHandle: HookHandle = async ({ event, resolve }) => {
	// ActivityPub actor & listen endpoints are read-only; POSTs here are SvelteKit form actions
	if (
		event.request.method === 'POST' &&
		(/^\/users\/[^/]+\/?$/.test(event.url.pathname) ||
			/^\/users\/[^/]+\/listens\/[^/]+\/?$/.test(event.url.pathname))
	) {
		return resolve(event);
	}
	return rawFedifyHandle({ event, resolve });
};

export const mobileApiHandle: HookHandle = async ({ event, resolve }) => {
	const response = await resolve(event);
	if (!isMobileApiPath(event.url.pathname)) {
		return response;
	}

	const isClientError = response.status >= 400 && response.status < 500;
	const contentType = (response.headers.get('content-type') ?? '').toLowerCase();

	if (isClientError && !contentType.includes('application/json')) {
		const rawBody = (await response.text().catch(() => '')).trim();
		const errorMessage =
			contentType.includes('text/html') || !rawBody
				? response.statusText || (response.status === 404 ? 'Not found' : 'Request failed')
				: rawBody;

		const headers = new Headers(response.headers);
		headers.delete('content-length');
		headers.set('content-type', 'application/json');
		headers.set('cache-control', PRIVATE_NO_STORE['Cache-Control']);

		if (event.request.method === 'HEAD') {
			return new Response(null, {
				status: response.status,
				statusText: response.statusText,
				headers
			});
		}

		return json(
			{ error: errorMessage },
			{
				status: response.status,
				statusText: response.statusText,
				headers
			}
		);
	}

	if (response.headers.get('cache-control')?.trim().toLowerCase() !== 'private, no-store') {
		const headers = new Headers(response.headers);
		headers.set('cache-control', PRIVATE_NO_STORE['Cache-Control']);
		return new Response(response.body, {
			status: response.status,
			statusText: response.statusText,
			headers
		});
	}

	return response;
};

export const handle = sequence(
	preFedifyHandle,
	mobileApiHandle,
	guardedFedifyHandle,
	sessionHandle
);
