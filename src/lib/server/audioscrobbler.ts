import { randomBytes, timingSafeEqual } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from './db';
import { actors, lastfmSessions, localAccounts, scrobbles } from './db/schema';
import { hashScrobbleToken } from './auth';
import {
	findAccountByScrobbleToken,
	recordScrobblesBatch,
	updateNowPlaying,
	type ScrobbleVisibility
} from './scrobble';
import { handleAudioscrobblerExtended } from './audioscrobbler-ext';

export interface ParsedAudioscrobblerTrack {
	artistName: string;
	trackName: string;
	albumName: string;
	albumArtist?: string | null;
	listenedAt: Date;
	durationMs: number | null;
	recordingMbid: string | null;
}

export const LFM_CORS_HEADERS: Record<string, string> = {
	'Access-Control-Allow-Origin': '*',
	'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
	'Access-Control-Allow-Headers': 'Content-Type'
};

function escapeXml(str: string): string {
	return (
		str
			// Strip illegal XML 1.0 control characters
			// eslint-disable-next-line no-control-regex
			.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
			.replace(/&/g, '&amp;')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;')
			.replace(/"/g, '&quot;')
			.replace(/'/g, '&apos;')
	);
}

export function lfmErrorResponse(code: number, message: string, asJson: boolean, status = 200) {
	if (asJson) {
		return new Response(JSON.stringify({ error: code, message }), {
			status,
			headers: { ...LFM_CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' }
		});
	}
	const xml = `<?xml version="1.0" encoding="utf-8"?>\n<lfm status="failed">\n  <error code="${code}">${escapeXml(message)}</error>\n</lfm>`;
	return new Response(xml, {
		status,
		headers: { ...LFM_CORS_HEADERS, 'Content-Type': 'application/xml; charset=utf-8' }
	});
}

export function lfmOkXml(innerXml: string) {
	const xml = `<?xml version="1.0" encoding="utf-8"?>\n<lfm status="ok">\n${innerXml}\n</lfm>`;
	return new Response(xml, {
		status: 200,
		headers: { ...LFM_CORS_HEADERS, 'Content-Type': 'application/xml; charset=utf-8' }
	});
}

export async function createMobileSession(username: string, passwordToken: string) {
	const cleanedUser = username.trim().toLowerCase();
	const cleanedPass = passwordToken.trim();
	if (!cleanedUser || !cleanedPass) return null;

	const [row] = await db
		.select({
			actor: actors,
			account: localAccounts
		})
		.from(localAccounts)
		.innerJoin(actors, eq(localAccounts.actorId, actors.id))
		.where(eq(localAccounts.username, cleanedUser))
		.limit(1);

	if (!row || !row.account.scrobbleTokenHash) return null;
	const expectedBuf = Buffer.from(row.account.scrobbleTokenHash, 'utf8');
	const actualBuf = Buffer.from(hashScrobbleToken(cleanedPass), 'utf8');
	if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
		return null;
	}

	const sessionKey = `lfm_${randomBytes(24).toString('hex')}`;
	await db.insert(lastfmSessions).values({
		keyHash: hashScrobbleToken(sessionKey),
		actorId: row.actor.id
	});

	return {
		name: row.account.username,
		key: sessionKey,
		subscriber: 0
	};
}

export async function findAccountByLastFmSessionKey(sk: string) {
	const trimmed = sk.trim();
	if (!trimmed) return null;

	// First check dedicated Audioscrobbler session keys
	const keyHash = hashScrobbleToken(trimmed);
	const [sessionRow] = await db
		.select({
			actor: actors,
			account: localAccounts
		})
		.from(lastfmSessions)
		.innerJoin(actors, eq(lastfmSessions.actorId, actors.id))
		.innerJoin(localAccounts, eq(localAccounts.actorId, actors.id))
		.where(eq(lastfmSessions.keyHash, keyHash))
		.limit(1);

	if (sessionRow) return sessionRow;

	// Convenience fallback: allow pasting a personal FediScrobble scrobble token directly as sk
	return findAccountByScrobbleToken(trimmed);
}

function parseScrobbleTimestamp(tsRaw: string | null): Date {
	const nowMs = Date.now();
	if (!tsRaw) return new Date(nowMs);
	const parsed = Number.parseInt(tsRaw, 10);
	if (!Number.isFinite(parsed) || parsed <= 0) return new Date(nowMs);
	const ms = parsed > 10_000_000_000 ? parsed : parsed * 1000;
	if (ms > nowMs + 10 * 60 * 1000) return new Date(nowMs);
	return new Date(ms);
}

export function parseAudioscrobblerBatch(params: URLSearchParams): ParsedAudioscrobblerTrack[] {
	const tracks: ParsedAudioscrobblerTrack[] = [];

	// Check indexed batch keys: artist[0], track[0], timestamp[0], ... (up to 50 per spec)
	for (let i = 0; i < 50; i++) {
		const artist = params.get(`artist[${i}]`)?.trim();
		const track = params.get(`track[${i}]`)?.trim();
		if (!artist && !track) continue;
		if (!artist || !track) continue;

		const album = params.get(`album[${i}]`)?.trim() || '';
		const albumArtist = params.get(`albumArtist[${i}]`)?.trim() || null;
		const listenedAt = parseScrobbleTimestamp(params.get(`timestamp[${i}]`));
		const durRaw = params.get(`duration[${i}]`);
		const durSec = durRaw ? Number.parseInt(durRaw, 10) : NaN;
		const durationMs = Number.isFinite(durSec) && durSec > 0 ? durSec * 1000 : null;
		const mbid = params.get(`mbid[${i}]`)?.trim() || null;

		tracks.push({
			artistName: artist,
			trackName: track,
			albumName: album,
			albumArtist,
			listenedAt,
			durationMs,
			recordingMbid: mbid
		});
	}

	if (tracks.length > 0) return tracks;

	// Single non-indexed scrobble submission
	const artist = params.get('artist')?.trim();
	const track = params.get('track')?.trim();
	if (artist && track) {
		const album = params.get('album')?.trim() || '';
		const albumArtist = params.get('albumArtist')?.trim() || null;
		const listenedAt = parseScrobbleTimestamp(params.get('timestamp'));
		const durRaw = params.get('duration');
		const durSec = durRaw ? Number.parseInt(durRaw, 10) : NaN;
		const durationMs = Number.isFinite(durSec) && durSec > 0 ? durSec * 1000 : null;
		const mbid = params.get('mbid')?.trim() || null;

		tracks.push({
			artistName: artist,
			trackName: track,
			albumName: album,
			albumArtist,
			listenedAt,
			durationMs,
			recordingMbid: mbid
		});
	}

	return tracks;
}

export async function handleAudioscrobblerRequest(params: URLSearchParams): Promise<Response> {
	const method = (params.get('method') || '').trim().toLowerCase();
	const asJson = (params.get('format') || '').trim().toLowerCase() === 'json';

	if (!method) {
		return lfmErrorResponse(6, 'Missing method parameter', asJson, 400);
	}

	if (method === 'auth.getmobilesession') {
		const username = params.get('username') || '';
		const password = params.get('password') || '';
		const session = await createMobileSession(username, password);
		if (!session) {
			return lfmErrorResponse(4, 'Invalid username or scrobble token password', asJson, 401);
		}
		if (asJson) {
			return new Response(JSON.stringify({ session }), {
				status: 200,
				headers: { ...LFM_CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' }
			});
		}
		return lfmOkXml(
			`  <session>\n    <name>${escapeXml(session.name)}</name>\n    <key>${escapeXml(session.key)}</key>\n    <subscriber>0</subscriber>\n  </session>`
		);
	}

	if (method === 'user.getinfo') {
		const userParam = (params.get('user') || '').trim().toLowerCase();
		const sk = params.get('sk') || '';
		const sessionOwner = sk ? await findAccountByLastFmSessionKey(sk) : null;

		const lookupTargetByUsername = async (uname: string) =>
			db
				.select({ actor: actors, account: localAccounts })
				.from(localAccounts)
				.innerJoin(actors, eq(localAccounts.actorId, actors.id))
				.where(eq(localAccounts.username, uname))
				.limit(1)
				.then((r) => r[0] ?? null);

		const resolved = userParam
			? sessionOwner && sessionOwner.account.username.toLowerCase() === userParam
				? sessionOwner
				: await lookupTargetByUsername(userParam)
			: sessionOwner;

		if (!resolved) {
			return lfmErrorResponse(6, 'User not found', asJson, 404);
		}

		const isSelfAuthenticated =
			Boolean(sessionOwner) && sessionOwner!.actor.id === resolved.actor.id;
		const countWhere = isSelfAuthenticated
			? eq(scrobbles.actorId, resolved.actor.id)
			: and(
					eq(scrobbles.actorId, resolved.actor.id),
					inArray(scrobbles.visibility, ['public', 'unlisted'])
				);
		const [countRow] = await db
			.select({ c: sql<number>`count(*)` })
			.from(scrobbles)
			.where(countWhere);
		const playcount = Number(countRow?.c ?? 0);

		if (asJson) {
			return new Response(
				JSON.stringify({
					user: {
						name: resolved.account.username,
						realname: resolved.actor.displayName || resolved.account.username,
						url: resolved.actor.uri,
						playcount: String(playcount)
					}
				}),
				{
					status: 200,
					headers: { ...LFM_CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' }
				}
			);
		}
		return lfmOkXml(
			`  <user>\n    <name>${escapeXml(resolved.account.username)}</name>\n    <realname>${escapeXml(resolved.actor.displayName || resolved.account.username)}</realname>\n    <url>${escapeXml(resolved.actor.uri)}</url>\n    <playcount>${playcount}</playcount>\n  </user>`
		);
	}

	if (method === 'track.updatenowplaying') {
		const sk = params.get('sk') || '';
		const match = await findAccountByLastFmSessionKey(sk);
		if (!match) {
			return lfmErrorResponse(9, 'Invalid session key', asJson, 401);
		}

		const artist = params.get('artist')?.trim();
		const track = params.get('track')?.trim();
		const album = params.get('album')?.trim() || '';
		if (!artist || !track) {
			return lfmErrorResponse(6, 'artist and track are required', asJson, 400);
		}

		const durRaw = params.get('duration');
		const durSec = durRaw ? Number.parseInt(durRaw, 10) : NaN;
		const durationMs = Number.isFinite(durSec) && durSec > 0 ? durSec * 1000 : null;
		const visibility = (match.account.defaultVisibility || 'public') as ScrobbleVisibility;

		await updateNowPlaying(match.actor.id, {
			artistName: artist,
			trackName: track,
			albumName: album,
			durationMs,
			visibility
		});

		if (asJson) {
			return new Response(
				JSON.stringify({
					nowplaying: {
						artist: { corrected: '0', '#text': artist },
						track: { corrected: '0', '#text': track },
						album: { corrected: '0', '#text': album },
						ignoredMessage: { code: '0', '#text': '' }
					}
				}),
				{
					status: 200,
					headers: { ...LFM_CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' }
				}
			);
		}
		return lfmOkXml(
			`  <nowplaying>\n    <track corrected="0">${escapeXml(track)}</track>\n    <artist corrected="0">${escapeXml(artist)}</artist>\n    <album corrected="0">${escapeXml(album)}</album>\n    <ignoredMessage code="0"></ignoredMessage>\n  </nowplaying>`
		);
	}

	const extended = await handleAudioscrobblerExtended(method, params, asJson);
	if (extended) return extended;

	if (method === 'track.scrobble') {
		const sk = params.get('sk') || '';
		const match = await findAccountByLastFmSessionKey(sk);
		if (!match) {
			return lfmErrorResponse(9, 'Invalid session key', asJson, 401);
		}

		const batch = parseAudioscrobblerBatch(params);
		if (batch.length === 0) {
			return lfmErrorResponse(6, 'At least one artist and track pair is required', asJson, 400);
		}

		const visibility = (match.account.defaultVisibility || 'public') as ScrobbleVisibility;
		const batchResult = await recordScrobblesBatch(
			match.actor.id,
			batch.map((item) => ({
				artistName: item.artistName,
				trackName: item.trackName,
				albumName: item.albumName,
				albumArtist: item.albumArtist ?? null,
				durationMs: item.durationMs,
				recordingMbid: item.recordingMbid,
				listenedAt: item.listenedAt,
				source: 'audioscrobbler-2.0',
				visibility,
				skipFederation: false,
				skipStream: false
			}))
		);

		const accepted = batchResult.recorded;
		const ignored = batchResult.duplicates;
		const results: Array<{ track: ParsedAudioscrobblerTrack; duplicate: boolean }> = batch.map(
			(track, idx) => ({
				track,
				duplicate: batchResult.results[idx]?.status !== 'recorded'
			})
		);

		if (asJson) {
			return new Response(
				JSON.stringify({
					scrobbles: {
						'@attr': { accepted, ignored },
						scrobble: results.map(({ track, duplicate }) => ({
							artist: { corrected: '0', '#text': track.artistName },
							track: { corrected: '0', '#text': track.trackName },
							album: { corrected: '0', '#text': track.albumName },
							timestamp: String(Math.floor(track.listenedAt.getTime() / 1000)),
							ignoredMessage: {
								code: '0',
								'#text': duplicate ? 'Duplicate within dedup window' : ''
							}
						}))
					}
				}),
				{
					status: 200,
					headers: { ...LFM_CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' }
				}
			);
		}

		const itemsXml = results
			.map(
				({ track, duplicate }) =>
					`    <scrobble>\n      <track corrected="0">${escapeXml(track.trackName)}</track>\n      <artist corrected="0">${escapeXml(track.artistName)}</artist>\n      <album corrected="0">${escapeXml(track.albumName)}</album>\n      <timestamp>${Math.floor(track.listenedAt.getTime() / 1000)}</timestamp>\n      <ignoredMessage code="0">${duplicate ? 'Duplicate within dedup window' : ''}</ignoredMessage>\n    </scrobble>`
			)
			.join('\n');

		return lfmOkXml(
			`  <scrobbles accepted="${accepted}" ignored="${ignored}">\n${itemsXml}\n  </scrobbles>`
		);
	}

	return lfmErrorResponse(3, `Unsupported method: ${method}`, asJson, 400);
}
