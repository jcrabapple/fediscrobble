import { createHash, randomBytes } from 'node:crypto';
import type { Cookies } from '@sveltejs/kit';
import { and, asc, eq, gt } from 'drizzle-orm';
import { db } from './db';
import { actors, localAccounts, oauthApps, oauthStates, sessions } from './db/schema';

export const SESSION_COOKIE_NAME = 'fs_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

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
	if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(cleaned)) {
		throw new Error(`Invalid Fediverse instance domain: ${cleaned}`);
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

export function generateScrobbleToken(): string {
	return `fs_${randomBytes(24).toString('hex')}`;
}

export async function ensureOAuthApp(instanceDomain: string, redirectUri: string) {
	const [existing] = await db
		.select()
		.from(oauthApps)
		.where(eq(oauthApps.instanceDomain, instanceDomain))
		.limit(1);

	if (existing && existing.redirectUri === redirectUri) {
		return existing;
	}

	const response = await fetch(`https://${instanceDomain}/api/v1/apps`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			client_name: 'FediScrobble',
			redirect_uris: redirectUri,
			scopes: 'read:accounts read:follows write:statuses',
			website: 'https://fediscrobble.snakepit.us'
		})
	});

	if (!response.ok) {
		const body = await response.text();
		throw new Error(
			`Failed to register OAuth app on ${instanceDomain}: ${response.status} ${body}`
		);
	}

	const data = (await response.json()) as { client_id: string; client_secret: string };
	const record = {
		instanceDomain,
		redirectUri,
		clientId: data.client_id,
		clientSecret: data.client_secret,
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

	return record;
}

export async function createOAuthState(
	instanceDomain: string,
	redirectUri: string
): Promise<string> {
	const state = randomBytes(24).toString('hex');
	await db.insert(oauthStates).values({
		state,
		instanceDomain,
		redirectUri,
		expiresAt: new Date(Date.now() + OAUTH_STATE_TTL_MS)
	});
	return state;
}

export async function consumeOAuthState(state: string) {
	const [record] = await db
		.select()
		.from(oauthStates)
		.where(and(eq(oauthStates.state, state), gt(oauthStates.expiresAt, new Date())))
		.limit(1);

	if (!record) return null;
	await db.delete(oauthStates).where(eq(oauthStates.state, state));
	return record;
}

export async function createSession(actorId: string, cookies: Cookies, isSecure: boolean) {
	const sessionId = randomBytes(32).toString('hex');
	const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

	await db.insert(sessions).values({
		id: sessionId,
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

	const [row] = await db
		.select({
			session: sessions,
			actor: actors,
			account: localAccounts
		})
		.from(sessions)
		.innerJoin(actors, eq(sessions.actorId, actors.id))
		.innerJoin(localAccounts, eq(localAccounts.actorId, actors.id))
		.where(and(eq(sessions.id, sessionId), gt(sessions.expiresAt, new Date())))
		.limit(1);

	if (!row) return null;
	return {
		actor: row.actor,
		account: row.account
	};
}

export async function destroySession(cookies: Cookies) {
	const sessionId = cookies.get(SESSION_COOKIE_NAME);
	if (sessionId) {
		await db.delete(sessions).where(eq(sessions.id, sessionId));
	}
	cookies.delete(SESSION_COOKIE_NAME, { path: '/' });
}

export async function isInstanceAdmin(
	actorId: string,
	username: string,
	handle: string
): Promise<boolean> {
	const configured = (process.env.ADMIN_USERNAMES || process.env.ADMIN_HANDLES || '')
		.split(',')
		.map((s) => s.trim().toLowerCase())
		.filter(Boolean);

	if (configured.length > 0) {
		const normUser = username.toLowerCase();
		const normHandle = handle.toLowerCase();
		const strippedHandle = normHandle.startsWith('@') ? normHandle.slice(1) : normHandle;
		return configured.some(
			(entry) =>
				entry === normUser ||
				entry === normHandle ||
				entry === strippedHandle ||
				entry.replace(/^@/, '') === strippedHandle
		);
	}

	// Single-user / self-hosted fallback: first registered local account is admin
	const [firstAccount] = await db
		.select({ actorId: localAccounts.actorId })
		.from(localAccounts)
		.orderBy(asc(localAccounts.createdAt))
		.limit(1);

	return firstAccount?.actorId === actorId;
}
