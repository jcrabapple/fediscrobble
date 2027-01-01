import type { LookupAddress, LookupOptions } from 'node:dns';
import dnsPromises from 'node:dns/promises';
import { isIP, type LookupFunction } from 'node:net';
import { Agent } from 'undici';

function ipv4ToUint32(ip: string): number | null {
	const parts = ip.split('.');
	if (parts.length !== 4) return null;
	let out = 0;
	for (const part of parts) {
		if (!/^\d{1,3}$/.test(part)) return null;
		const n = Number(part);
		if (n < 0 || n > 255) return null;
		out = ((out << 8) | n) >>> 0;
	}
	return out;
}

function inCidr4(ipNum: number, base: string, prefixLen: number): boolean {
	const baseNum = ipv4ToUint32(base);
	if (baseNum === null) return false;
	const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
	return (ipNum & mask) >>> 0 === (baseNum & mask) >>> 0;
}

function isPrivateIpv4Num(ipNum: number): boolean {
	return (
		inCidr4(ipNum, '0.0.0.0', 8) ||
		inCidr4(ipNum, '10.0.0.0', 8) ||
		inCidr4(ipNum, '100.64.0.0', 10) ||
		inCidr4(ipNum, '127.0.0.0', 8) ||
		inCidr4(ipNum, '169.254.0.0', 16) ||
		inCidr4(ipNum, '172.16.0.0', 12) ||
		inCidr4(ipNum, '192.0.0.0', 24) ||
		inCidr4(ipNum, '192.0.2.0', 24) ||
		inCidr4(ipNum, '192.168.0.0', 16) ||
		inCidr4(ipNum, '198.18.0.0', 15) ||
		inCidr4(ipNum, '198.51.100.0', 24) ||
		inCidr4(ipNum, '203.0.113.0', 24) ||
		inCidr4(ipNum, '224.0.0.0', 4) ||
		inCidr4(ipNum, '240.0.0.0', 4)
	);
}

/** Expand an IPv6 literal into 8 16-bit words (or null if invalid). */
function parseIpv6Words(rawIp: string): number[] | null {
	const zoneStripped = rawIp.split('%')[0].toLowerCase();
	// Handle dotted-quad tail like ::ffff:127.0.0.1
	let normalized = zoneStripped;
	const lastColon = normalized.lastIndexOf(':');
	if (lastColon !== -1 && normalized.slice(lastColon + 1).includes('.')) {
		const v4Num = ipv4ToUint32(normalized.slice(lastColon + 1));
		if (v4Num === null) return null;
		const hi = ((v4Num >>> 16) & 0xffff).toString(16);
		const lo = (v4Num & 0xffff).toString(16);
		normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
	}

	const halves = normalized.split('::');
	if (halves.length > 2) return null;

	const left = halves[0] ? halves[0].split(':') : [];
	const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
	const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
	if ((halves.length === 1 && left.length !== 8) || (halves.length === 2 && missing < 1)) {
		return null;
	}

	const groups = [...left, ...Array<string>(missing).fill('0'), ...right];
	if (groups.length !== 8) return null;

	const words: number[] = [];
	for (const g of groups) {
		if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
		words.push(parseInt(g, 16));
	}
	return words;
}

function isPrivateIpv6(ip: string): boolean {
	const words = parseIpv6Words(ip);
	if (!words) return true;

	const allZeroFirst6 =
		words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0 && words[4] === 0;
	// :: (unspecified) or ::1 (loopback)
	if (allZeroFirst6 && words[5] === 0 && words[6] === 0 && (words[7] === 0 || words[7] === 1)) {
		return true;
	}
	// IPv4-mapped ::ffff:w6:w7 or IPv4-compatible ::w6:w7
	if (allZeroFirst6 && (words[5] === 0xffff || words[5] === 0)) {
		const ipv4Num = ((words[6] << 16) | words[7]) >>> 0;
		return isPrivateIpv4Num(ipv4Num);
	}
	// NAT64 well-known prefix 64:ff9b::/96 and local-use 64:ff9b:1::/48
	if (words[0] === 0x0064 && words[1] === 0xff9b) {
		if (words[2] === 0x0001) return true;
		if (words[2] === 0 && words[3] === 0 && words[4] === 0 && words[5] === 0) {
			const ipv4Num = ((words[6] << 16) | words[7]) >>> 0;
			return isPrivateIpv4Num(ipv4Num);
		}
	}
	// IPv4-translated ::ffff:0:0/96
	if (
		words[0] === 0 &&
		words[1] === 0 &&
		words[2] === 0 &&
		words[3] === 0 &&
		words[4] === 0xffff &&
		words[5] === 0
	) {
		return true;
	}
	// 6to4 2002::/16 (embeds IPv4 in words[1] & words[2])
	if (words[0] === 0x2002) {
		const ipv4Num = ((words[1] << 16) | words[2]) >>> 0;
		return isPrivateIpv4Num(ipv4Num);
	}
	// Discard-only 100::/64
	if (words[0] === 0x0100 && words[1] === 0 && words[2] === 0 && words[3] === 0) return true;
	// Unique local fc00::/7
	if ((words[0] & 0xfe00) === 0xfc00) return true;
	// Link-local fe80::/10 and deprecated site-local fec0::/10
	if ((words[0] & 0xffc0) === 0xfe80 || (words[0] & 0xffc0) === 0xfec0) return true;
	// Multicast ff00::/8
	if ((words[0] & 0xff00) === 0xff00) return true;
	// Documentation 2001:db8::/32
	if (words[0] === 0x2001 && words[1] === 0x0db8) return true;

	return false;
}

export function isPrivateHost(hostname: string): boolean {
	const h = hostname
		.trim()
		.toLowerCase()
		.replace(/^\[|\]$/g, '')
		.replace(/\.+$/, '');
	if (!h || h.startsWith('.') || h.includes('..')) return true;

	if (
		h === 'localhost' ||
		h.endsWith('.localhost') ||
		h.endsWith('.local') ||
		h.endsWith('.internal') ||
		h.endsWith('.home.arpa')
	) {
		return true;
	}

	const v4 = ipv4ToUint32(h);
	if (v4 !== null) {
		return isPrivateIpv4Num(v4);
	}

	const ipKind = isIP(h);
	if (ipKind === 6 || h.includes(':')) {
		return isPrivateIpv6(h);
	}

	// Reject octal/hex/integer single-label IPv4 representations like 2130706433 or 0x7f000001
	if (/^(?:0x[0-9a-f]+|\d+)$/i.test(h)) {
		return true;
	}

	return false;
}

export function assertPublicHttpUrl(raw: string, label = 'URL'): URL {
	let parsed: URL;
	try {
		parsed = new URL(raw.trim());
	} catch {
		throw new Error(`Invalid ${label}`);
	}
	if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
		throw new Error(`${label} must use http or https`);
	}
	if (parsed.username || parsed.password) {
		throw new Error(`${label} must not include embedded credentials`);
	}
	if (isPrivateHost(parsed.hostname)) {
		throw new Error(`Private or loopback ${label}s are not allowed`);
	}
	return parsed;
}

function normalizeHostname(hostname: string): string {
	return hostname
		.trim()
		.toLowerCase()
		.replace(/^\[|\]$/g, '')
		.replace(/\.+$/, '');
}

export function createPinnedLookup(
	expectedHostname: string,
	records: readonly LookupAddress[]
): LookupFunction {
	const expected = normalizeHostname(expectedHostname);
	const pinnedRecords: LookupAddress[] = records.map(({ address, family }) => ({
		address,
		family
	}));

	return (hostname, options, callback) => {
		const requested = normalizeHostname(hostname);
		const opts: LookupOptions = typeof options === 'object' && options !== null ? options : {};
		const wantsAll = Boolean(opts.all);

		if (requested !== expected) {
			const err = new Error(`Unexpected DNS lookup for unpinned host: ${hostname}`);
			callback(err, wantsAll ? [] : '');
			return;
		}

		const requestedFamily =
			opts.family === 4 || opts.family === 'IPv4'
				? 4
				: opts.family === 6 || opts.family === 'IPv6'
					? 6
					: 0;

		const matching =
			requestedFamily === 0
				? pinnedRecords
				: pinnedRecords.filter((rec) => rec.family === requestedFamily);

		if (matching.length === 0) {
			const err = new Error(
				`No pinned IP address available for ${expected}${requestedFamily ? ` (IPv${requestedFamily})` : ''}`
			);
			callback(err, wantsAll ? [] : '');
			return;
		}

		if (wantsAll) {
			callback(
				null,
				matching.map(({ address, family }) => ({ address, family }))
			);
			return;
		}

		const first = matching[0];
		callback(null, first.address, first.family);
	};
}

export function createPinnedAgent(
	expectedHostname: string,
	records: readonly LookupAddress[]
): Agent {
	const lookup = createPinnedLookup(expectedHostname, records);
	return new Agent({
		keepAliveTimeout: 1_000,
		keepAliveMaxTimeout: 1_000,
		connect: { lookup }
	});
}

type UndiciRequestInit = RequestInit & { dispatcher?: Agent };

async function assertResolvedHostIsPublic(
	hostname: string,
	label = 'URL'
): Promise<LookupAddress[]> {
	const clean = normalizeHostname(hostname);
	if (isPrivateHost(clean)) {
		throw new Error(`Private or loopback ${label}s are not allowed`);
	}
	const ipKind = isIP(clean);
	if (ipKind !== 0) {
		return [{ address: clean, family: ipKind }];
	}
	if (process.env.VITEST) return [];

	const records = await dnsPromises.lookup(clean, { all: true, verbatim: true });
	if (!records || records.length === 0) {
		throw new Error(`Could not resolve ${label} host`);
	}
	for (const rec of records) {
		if (isPrivateHost(rec.address)) {
			throw new Error(`Private or loopback ${label}s are not allowed`);
		}
	}
	return records;
}

export async function safePublicFetch(
	rawUrl: string,
	init: RequestInit = {},
	maxRedirects = 3
): Promise<Response> {
	let currentParsed = assertPublicHttpUrl(rawUrl);
	let currentRecords = await assertResolvedHostIsPublic(currentParsed.hostname);

	let currentInit: RequestInit = {
		...init,
		signal: init.signal ?? AbortSignal.timeout(8_000)
	};

	for (let hop = 0; hop <= maxRedirects; hop++) {
		const agent =
			currentRecords.length > 0
				? createPinnedAgent(currentParsed.hostname, currentRecords)
				: undefined;
		const fetchInit: UndiciRequestInit = {
			...currentInit,
			redirect: 'manual',
			...(agent ? { dispatcher: agent } : {})
		};

		let res: Response;
		try {
			res = await fetch(currentParsed.href, fetchInit);
		} catch (err) {
			await agent?.destroy().catch(() => {});
			throw err;
		}

		if (res.status >= 300 && res.status < 400) {
			const location = res.headers.get('location');
			if (!location || hop === maxRedirects) {
				if (location && hop === maxRedirects) {
					await res.body?.cancel().catch(() => {});
					await agent?.close().catch(() => {});
					throw new Error('Too many redirects');
				}
				void agent?.close().catch(() => {});
				return res;
			}

			await res.body?.cancel().catch(() => {});
			await agent?.close().catch(() => {});
			const nextUrl = new URL(location, currentParsed.href).href;
			const nextParsed = assertPublicHttpUrl(nextUrl, 'redirect URL');
			const nextRecords = await assertResolvedHostIsPublic(nextParsed.hostname, 'redirect URL');

			// Refuse cross-origin redirects when a request body is attached (prevents 307/308 credential forwarding)
			if (nextParsed.origin !== currentParsed.origin && currentInit.body !== undefined) {
				throw new Error('Cross-origin redirect with request body is not allowed');
			}

			// Strip sensitive headers on cross-origin redirect
			if (nextParsed.origin !== currentParsed.origin && currentInit.headers) {
				const stripped = new Headers(currentInit.headers);
				stripped.delete('authorization');
				stripped.delete('cookie');
				currentInit = { ...currentInit, headers: stripped };
			}

			// Standard HTTP 301/302/303 POST -> GET rewrite
			const method = (currentInit.method ?? 'GET').toUpperCase();
			if (
				(res.status === 301 || res.status === 302 || res.status === 303) &&
				method !== 'GET' &&
				method !== 'HEAD'
			) {
				currentInit = { ...currentInit, method: 'GET', body: undefined };
			}

			currentParsed = nextParsed;
			currentRecords = nextRecords;
			continue;
		}

		void agent?.close().catch(() => {});
		return res;
	}

	throw new Error('Too many redirects');
}

export async function readBoundedText(res: Response, maxBytes = 1_048_576): Promise<string> {
	const declared = Number(res.headers.get('content-length') || '0');
	if (Number.isFinite(declared) && declared > maxBytes) {
		await res.body?.cancel().catch(() => {});
		throw new Error(`Response exceeds maximum size (${maxBytes} bytes)`);
	}
	if (!res.body) return '';
	const reader = res.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		if (value) {
			total += value.byteLength;
			if (total > maxBytes) {
				await reader.cancel().catch(() => {});
				throw new Error(`Response exceeds maximum size (${maxBytes} bytes)`);
			}
			chunks.push(value);
		}
	}
	return Buffer.concat(chunks).toString('utf8');
}

export async function readBoundedJson<T = unknown>(
	res: Response,
	maxBytes = 1_048_576
): Promise<T> {
	const text = await readBoundedText(res, maxBytes);
	return JSON.parse(text) as T;
}

export function getPublicOrigin(fallbackOrigin?: string): string {
	return (process.env.PUBLIC_ORIGIN || fallbackOrigin || 'https://fediscrobble.app').replace(
		/\/+$/,
		''
	);
}
