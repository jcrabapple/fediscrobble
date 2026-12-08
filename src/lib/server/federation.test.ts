import { describe, expect, it } from 'vitest';
import { federation } from './federation';

describe('Fedify ActivityPub endpoints', () => {
	it('serves NodeInfo 2.1 metadata for fediscrobble', async () => {
		const res = await federation.fetch(
			new Request('https://fediscrobble.snakepit.us/nodeinfo/2.1', {
				headers: { Accept: 'application/json' }
			}),
			{ contextData: undefined }
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			software: { name: string };
			protocols: string[];
		};
		expect(body.software.name).toBe('fediscrobble');
		expect(body.protocols).toContain('activitypub');
	});

	it('returns 404 for unknown WebFinger resource', async () => {
		const res = await federation.fetch(
			new Request(
				'https://fediscrobble.snakepit.us/.well-known/webfinger?resource=acct:nobody@fediscrobble.snakepit.us'
			),
			{ contextData: undefined }
		);
		expect(res.status).toBe(404);
	});
});
