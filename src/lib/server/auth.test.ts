import { describe, expect, it, vi } from 'vitest';
import {
	generateScrobbleToken,
	hashScrobbleToken,
	normalizeInstanceDomain,
	sanitizeUsername
} from './auth';
import { POST as loginPost } from '../../routes/auth/login/+server';

describe('normalizeInstanceDomain', () => {
	it('extracts domain from @user@instance handles', () => {
		expect(normalizeInstanceDomain('@jason@dmv.community')).toBe('dmv.community');
		expect(normalizeInstanceDomain('jason@mastodon.social')).toBe('mastodon.social');
	});

	it('extracts domain from bare domains and URLs', () => {
		expect(normalizeInstanceDomain('https://gts.snakepit.us/@jason')).toBe('gts.snakepit.us');
		expect(normalizeInstanceDomain('DMV.Community')).toBe('dmv.community');
	});

	it('rejects empty or invalid domains', () => {
		expect(() => normalizeInstanceDomain('')).toThrow();
		expect(() => normalizeInstanceDomain('not-a-domain')).toThrow();
	});
});

describe('sanitizeUsername & scrobble tokens', () => {
	it('normalizes usernames safely', () => {
		expect(sanitizeUsername('Jason.Crabtree')).toBe('jason_crabtree');
		expect(sanitizeUsername('---')).toBe('listener');
	});

	it('generates prefixed tokens and deterministic sha256 hashes', () => {
		const token = generateScrobbleToken();
		expect(token.startsWith('fs_')).toBe(true);
		expect(token.length).toBe(51);
		expect(hashScrobbleToken(token)).toBe(hashScrobbleToken(token));
		expect(hashScrobbleToken(token)).not.toBe(token);
	});

	it('redirects externally to Mastodon OAuth authorize URL on POST /auth/login', async () => {
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
			new Response(JSON.stringify({ client_id: 'cid_123', client_secret: 'csec_456' }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' }
			})
		);

		try {
			const form = new FormData();
			form.set('handle', '@jason@dmv.community');
			const req = new Request('https://fediscrobble.snakepit.us/auth/login', {
				method: 'POST',
				body: form
			});
			const res = await loginPost({
				request: req,
				url: new URL(req.url)
			} as Parameters<typeof loginPost>[0]);

			expect(res.status).toBe(302);
			const location = res.headers.get('location') || '';
			expect(location).toContain('https://dmv.community/oauth/authorize?');
			expect(location).toContain('client_id=cid_123');
		} finally {
			fetchMock.mockRestore();
		}
	});
});
