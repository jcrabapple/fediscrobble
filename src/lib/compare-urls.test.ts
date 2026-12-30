import { describe, expect, it } from 'vitest';
import { buildCompareQuery, compareHref, isActiveNeighbor } from './compare-urls';

describe('compare-urls', () => {
	it('builds query strings and compare URLs for local usernames and federated handles', () => {
		expect(buildCompareQuery({ a: 'jamie', b: 'maya', period: '30d' })).toBe(
			'a=jamie&b=maya&period=30d'
		);
		expect(compareHref({ a: 'jamie', b: 'maya', period: 'all' })).toBe(
			'/compare?a=jamie&b=maya&period=all'
		);
		expect(
			compareHref({ a: 'jamie', b: '@remote@music.example', period: '30d' }, '/app/compare')
		).toBe('/app/compare?a=jamie&b=%40remote%40music.example&period=30d');
	});

	it('matches active neighbors by username, @username, full handle, or case-insensitive variants', () => {
		const localNeighbor = { username: 'maya', handle: '@maya@fediscrobble.app' };
		const remoteNeighbor = { username: null, handle: '@remote@music.example' };

		expect(isActiveNeighbor('maya', localNeighbor)).toBe(true);
		expect(isActiveNeighbor('@maya', localNeighbor)).toBe(true);
		expect(isActiveNeighbor('MAYA', localNeighbor)).toBe(true);
		expect(isActiveNeighbor('@maya@fediscrobble.app', localNeighbor)).toBe(true);
		expect(isActiveNeighbor('maya@fediscrobble.app', localNeighbor)).toBe(true);
		expect(isActiveNeighbor('  @Maya@FediScrobble.app  ', localNeighbor)).toBe(true);
		expect(isActiveNeighbor('devon', localNeighbor)).toBe(false);
		expect(isActiveNeighbor('', localNeighbor)).toBe(false);
		expect(isActiveNeighbor(null, localNeighbor)).toBe(false);

		expect(isActiveNeighbor('@remote@music.example', remoteNeighbor)).toBe(true);
		expect(isActiveNeighbor('remote@music.example', remoteNeighbor)).toBe(true);
		expect(isActiveNeighbor('remote', remoteNeighbor)).toBe(false);
	});
});
