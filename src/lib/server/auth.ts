import { createHash, randomBytes } from 'node:crypto';
import type { Cookies } from '@sveltejs/kit';
import { and, asc, eq, gt, lt, or } from 'drizzle-orm';
import { decryptSecret, encryptSecret } from './crypto';
import { db } from './db';
import { actors, localAccounts, oauthApps, oauthStates, sessions } from './db/schema';
import { isPrivateHost, safePublicFetch } from './url';

export const SESSION_COOKIE_NAME = 'fs_session';
export const OAUTH_STATE_COOKIE_NAME = 'fs_oauth_state';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

export function getAllowedInstances(): string[] {
	return (process.env.ALLOWED_INSTANCES || '')
		.split(',')
		.map((s) => s.trim().toLowerCase().replace(/\.+$/, ''))
		.filter(Boolean);
}

export function isInstanceAllowed(domain: string): boolean {
	const allowed = getAllowedInstances();
	if (allowed.length === 0) return true;
	const lower = domain.toLowerCase();
	return allowed.some((rule) => {
		if (rule.startsWith('*.')) {
			const suffix = rule.slice(1); // ".example.org"
			return lower.endsWith(suffix) && lower.length > suffix.length;
		}
		return lower === rule;
	});
}

export function normalizeInstanceDomain(rawInput: string): string {
	let cleaned = rawInput.trim().toLowerCase();
	if (!cleaned) {
		throw new Error('Please enter your Fediverse handle or instance domain.');
	}
	cleaned = cleaned.replace(/^https?:\/\//, '').split('/')[0];
	if (cleaned.startsWith('@')) {
		cleaned = cleaned.slice(1);
	}
	if (cleaned.includes('@')) {
		const parts = cleaned.split('@');
		cleaned = parts[parts.length - 1];
	}
	cleaned = cleaned.replace(/\.+$/, '');
	if (
		!cleaned ||
		cleaned.startsWith('.') ||
		cleaned.includes('..') ||
		!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(cleaned) ||
		!/\.[a-z]{2,}$/i.test(cleaned) ||
		isPrivateHost(cleaned)
	) {
		throw new Error(`Invalid Fediverse instance domain: ${cleaned}`);
	}
	if (!isInstanceAllowed(cleaned)) {
		throw new Error(`Logins from ${cleaned} are not enabled on this FediScrobble server.`);
	}
	return cleaned;
}

export function sanitizeUsername(raw: string): string {
	const base = raw
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9_]/g, '_')
		.replace(/^_+|_+$/g, '');
	return base || 'listener';
}

export function hashScrobbleToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

function hashSessionId(sessionId: string): string {
	return createHash('sha256').update(sessionId).digest('hex');
}

export function generateScrobbleToken(): string {
	return `fs_${randomBytes(24).toString('hex')}`;
}

export async function ensureOAuthApp(
	instanceDomain: string,
	redirectUri: string,
	websiteOrigin?: string
) {
	if (!isInstanceAllowed(instanceDomain) || isPrivateHost(instanceDomain)) {
		throw new Error(`Disallowed OAuth instance: ${instanceDomain}`);
	}

	const [existing] = await db
		.select()
		.from(oauthApps)
		.where(eq(oauthApps.instanceDomain, instanceDomain))
		.limit(1);

	if (existing && existing.redirectUri === redirectUri) {
		return {
			...existing,
			clientSecret: decryptSecret(existing.clientSecret)
		};
	}

	const website =
		websiteOrigin ||
		(process.env.PUBLIC_ORIGIN?.trim() || 'https://fediscrobble.app').replace(/\/+$/, '');

	const response = await safePublicFetch(
		`https://${instanceDomain}/api/v1/apps`,
		{
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				client_name: 'FediScrobble',
				redirect_uris: redirectUri,
				scopes: 'read:accounts read:follows write:statuses',
				website
			})
		},
		0
	);

	if (!response.ok) {
		const body = (await response.text()).slice(0, 300);
		throw new Error(
			`Failed to register OAuth app on ${instanceDomain}: ${response.status} ${body}`
		);
	}

	const data = (await response.json()) as { client_id?: string; client_secret?: string };
	if (
		typeof data.client_id !== 'string' ||
		!data.client_id ||
		typeof data.client_secret !== 'string' ||
		!data.client_secret
	) {
		throw new Error(`Invalid OAuth app registration response from ${instanceDomain}`);
	}

	const encryptedSecret = encryptSecret(data.client_secret);
	const record = {
		instanceDomain,
		redirectUri,
		clientId: data.client_id,
		clientSecret: encryptedSecret,
		createdAt: new Date()
	};

	await db
		.insert(oauthApps)
		.values(record)
		.onConflictDoUpdate({
			target: oauthApps.instanceDomain,
			set: {
				redirectUri: record.redirectUri,
				clientId: record.clientId,
				clientSecret: record.clientSecret
			}
		});

	return {
		...record,
		clientSecret: data.client_secret
	};
}

export async function createOAuthState(
	instanceDomain: string,
	redirectUri: string
): Promise<string> {
	const now = new Date();
	await db.delete(oauthStates).where(lt(oauthStates.expiresAt, now));

	const state = randomBytes(24).toString('hex');
	await db.insert(oauthStates).values({
		state,
		instanceDomain,
		redirectUri,
		expiresAt: new Date(now.getTime() + OAUTH_STATE_TTL_MS)
	});
	return state;
}

export async function consumeOAuthState(state: string) {
	const [record] = await db
		.delete(oauthStates)
		.where(and(eq(oauthStates.state, state), gt(oauthStates.expiresAt, new Date())))
		.returning();

	return record ?? null;
}

export async function createSession(actorId: string, cookies: Cookies, isSecure: boolean) {
	const now = new Date();
	const priorRaw = cookies.get(SESSION_COOKIE_NAME);
	if (priorRaw) {
		const priorHashed = hashSessionId(priorRaw);
		await db.delete(sessions).where(or(eq(sessions.id, priorHashed), eq(sessions.id, priorRaw)));
	}
	await db.delete(sessions).where(lt(sessions.expiresAt, now));

	const sessionId = randomBytes(32).toString('hex');
	const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);

	await db.insert(sessions).values({
		id: hashSessionId(sessionId),
		actorId,
		expiresAt
	});

	cookies.set(SESSION_COOKIE_NAME, sessionId, {
		path: '/',
		httpOnly: true,
		sameSite: 'lax',
		secure: isSecure,
		expires: expiresAt
	});
}

export async function getSessionUser(cookies: Cookies) {
	const sessionId = cookies.get(SESSION_COOKIE_NAME);
	if (!sessionId) return null;

	const hashed = hashSessionId(sessionId);
	const [row] = await db
		.select({
			session: sessions,
			actor: actors,
			account: localAccounts
		})
		.from(sessions)
		.innerJoin(actors, eq(sessions.actorId, actors.id))
		.innerJoin(localAccounts, eq(localAccounts.actorId, actors.id))
		.where(
			and(
				or(eq(sessions.id, hashed), eq(sessions.id, sessionId)),
				gt(sessions.expiresAt, new Date())
			)
		)
		.limit(1);

	if (!row) return null;
	return {
		actor: row.actor,
		account: {
			...row.account,
			accessToken: decryptSecret(row.account.accessToken)
		}
	};
}

export async function destroySession(cookies: Cookies) {
	const sessionId = cookies.get(SESSION_COOKIE_NAME);
	if (sessionId) {
		const hashed = hashSessionId(sessionId);
		await db.delete(sessions).where(or(eq(sessions.id, hashed), eq(sessions.id, sessionId)));
	}
	cookies.delete(SESSION_COOKIE_NAME, { path: '/' });
}

export async function isInstanceAdmin(
	actorId: string,
	username: string,
	handle: string
): Promise<boolean> {
	const configured = (process.env.ADMIN_HANDLES || process.env.ADMIN_USERNAMES || '')
		.split(',')
		.map((s) => s.trim().toLowerCase())
		.filter(Boolean);

	if (configured.length > 0) {
		const [acct] = await db
			.select({
				instanceDomain: localAccounts.instanceDomain,
				mastodonActorUri: localAccounts.mastodonActorUri
			})
			.from(localAccounts)
			.where(eq(localAccounts.actorId, actorId))
			.limit(1);

		const normUser = username.toLowerCase();
		const normHandle = handle.toLowerCase();
		const strippedHandle = normHandle.startsWith('@') ? normHandle.slice(1) : normHandle;

		// Extract remote Fediverse handle (e.g. jcrabapple@dmv.community) when available
		let remoteFediverseHandle = '';
		if (acct) {
			try {
				const parsedUri = new URL(acct.mastodonActorUri);
				const m = parsedUri.pathname.match(/^\/(?:users\/|@)([^/?#]+)\/?$/);
				if (m?.[1]) {
					remoteFediverseHandle = `${decodeURIComponent(m[1]).toLowerCase()}@${acct.instanceDomain.toLowerCase()}`;
				}
			} catch {
				// Ignore malformed legacy URIs
			}
		}

		return configured.some((entry) => {
			const cleanEntry = entry.replace(/^@/, '');
			if (cleanEntry.includes('@')) {
				return (
					cleanEntry === strippedHandle ||
					(remoteFediverseHandle !== '' && cleanEntry === remoteFediverseHandle)
				);
			}
			return cleanEntry === normUser;
		});
	}

	if (process.env.SINGLE_USER_MODE === '0') {
		return false;
	}

	// Single-user / self-hosted fallback: first registered local account is admin
	const [firstAccount] = await db
		.select({ actorId: localAccounts.actorId })
		.from(localAccounts)
		.orderBy(asc(localAccounts.createdAt))
		.limit(1);

	return firstAccount?.actorId === actorId;
}
