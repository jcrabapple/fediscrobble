import { describe, expect, it } from 'vitest';
import {
	generateScrobbleToken,
	hashScrobbleToken,
	normalizeInstanceDomain,
	sanitizeUsername
} from './auth';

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
});
