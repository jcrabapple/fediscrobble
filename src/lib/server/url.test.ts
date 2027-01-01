import type { LookupAddress } from 'node:dns';
import dns from 'node:dns';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Agent } from 'undici';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinnedAgent, createPinnedLookup, safePublicFetch } from './url';

type UndiciInit = RequestInit & { dispatcher?: Agent };
type LookupAllFn = (
	hostname: string,
	options?: { all?: boolean; verbatim?: boolean }
) => Promise<LookupAddress[]>;

function inputToUrl(input: string | URL | Request): string {
	if (typeof input === 'string') return input;
	if (input instanceof URL) return input.href;
	return input.url;
}

function getDispatcher(init: unknown): Agent | undefined {
	if (typeof init === 'object' && init !== null && 'dispatcher' in init) {
		return init.dispatcher instanceof Agent ? init.dispatcher : undefined;
	}
	return undefined;
}

function mockDnsLookup(impl: LookupAllFn) {
	return vi
		.spyOn(dns.promises, 'lookup')
		.mockImplementation(impl as unknown as typeof dns.promises.lookup);
}

function runLookup(
	lookupFn: ReturnType<typeof createPinnedLookup>,
	hostname: string,
	options: { all?: boolean; family?: number } = {}
): Promise<{
	err: NodeJS.ErrnoException | null;
	address: string | LookupAddress[];
	family?: number;
}> {
	return new Promise((resolve) => {
		lookupFn(hostname, options, (err, address, family) => {
			resolve({ err, address, family });
		});
	});
}

describe('createPinnedLookup', () => {
	it('returns pinned IPv4/IPv6 records in single and all modes without system DNS', async () => {
		const lookupFn = createPinnedLookup('Example.INVALID.', [
			{ address: '93.184.216.34', family: 4 },
			{ address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 }
		]);

		const single = await runLookup(lookupFn, 'example.invalid');
		expect(single.err).toBeNull();
		expect(single.address).toBe('93.184.216.34');
		expect(single.family).toBe(4);

		const all = await runLookup(lookupFn, 'EXAMPLE.INVALID.', { all: true });
		expect(all.err).toBeNull();
		expect(all.address).toEqual([
			{ address: '93.184.216.34', family: 4 },
			{ address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 }
		]);

		const ipv6Only = await runLookup(lookupFn, 'example.invalid', { all: true, family: 6 });
		expect(ipv6Only.err).toBeNull();
		expect(ipv6Only.address).toEqual([
			{ address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 }
		]);
	});

	it('rejects mismatched hostnames and unavailable address families instead of falling back to system DNS', async () => {
		const lookupFn = createPinnedLookup('allowed.example.invalid', [
			{ address: '93.184.216.34', family: 4 }
		]);

		const mismatched = await runLookup(lookupFn, 'other.example.invalid', { all: true });
		expect(mismatched.err).toBeInstanceOf(Error);
		expect(mismatched.err?.message).toContain('Unexpected DNS lookup');

		const wrongFamily = await runLookup(lookupFn, 'allowed.example.invalid', { family: 6 });
		expect(wrongFamily.err).toBeInstanceOf(Error);
		expect(wrongFamily.err?.message).toContain('No pinned IP address');
	});
});

describe('createPinnedAgent', () => {
	it('connects to the pinned IP while preserving the original Host header and closing cleanly', async () => {
		let receivedHost = '';
		const server = http.createServer((req, res) => {
			receivedHost = req.headers.host ?? '';
			res.writeHead(200, { 'content-type': 'text/plain' });
			res.end('pinned-ok');
		});

		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		const { port } = server.address() as AddressInfo;

		const dnsSpy = vi.spyOn(dns.promises, 'lookup').mockImplementation(() => {
			return Promise.reject(new Error('system DNS must not be called'));
		});

		const agent = createPinnedAgent('rebind-host.example.invalid', [
			{ address: '127.0.0.1', family: 4 }
		]);

		try {
			const init: UndiciInit = { dispatcher: agent };
			const res = await fetch(`http://rebind-host.example.invalid:${port}/check`, init);
			const closePromise = agent.close();
			const body = await res.text();
			await closePromise;

			expect(body).toBe('pinned-ok');
			expect(receivedHost).toBe(`rebind-host.example.invalid:${port}`);
			expect(dnsSpy).not.toHaveBeenCalled();
			expect(agent.closed).toBe(true);
			expect(agent.destroyed).toBe(true);
		} finally {
			dnsSpy.mockRestore();
			await agent.destroy().catch(() => {});
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});
});

describe('safePublicFetch IP pinning', () => {
	beforeEach(() => {
		vi.stubEnv('VITEST', '');
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	it('resolves DNS once and passes a pinned Undici Agent dispatcher to fetch', async () => {
		const lookupSpy = mockDnsLookup(() =>
			Promise.resolve([{ address: '93.184.216.34', family: 4 }])
		);

		const captured: Array<{ url: string; init?: RequestInit; dispatcher?: Agent }> = [];
		vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
			captured.push({ url: inputToUrl(input), init, dispatcher: getDispatcher(init) });
			return Promise.resolve(new Response('ok', { status: 200 }));
		});

		const res = await safePublicFetch('https://rebind-test.example.invalid/health');
		expect(await res.text()).toBe('ok');
		expect(lookupSpy).toHaveBeenCalledTimes(1);
		expect(lookupSpy).toHaveBeenCalledWith('rebind-test.example.invalid', {
			all: true,
			verbatim: true
		});
		expect(captured).toHaveLength(1);
		expect(captured[0].url).toBe('https://rebind-test.example.invalid/health');
		expect(Boolean(captured[0].init && captured[0].dispatcher)).toBe(true);
		expect(captured[0].dispatcher).toBeInstanceOf(Agent);
	});

	it('prevents DNS rebinding by never performing a second lookup after initial validation', async () => {
		let lookupCount = 0;
		const lookupSpy = mockDnsLookup(() => {
			lookupCount++;
			if (lookupCount === 1) {
				return Promise.resolve([{ address: '93.184.216.34', family: 4 }]);
			}
			return Promise.resolve([{ address: '127.0.0.1', family: 4 }]);
		});

		let capturedDispatcher: Agent | undefined;
		vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => {
			capturedDispatcher = getDispatcher(init);
			return Promise.resolve(new Response('safe', { status: 200 }));
		});

		const res = await safePublicFetch('https://rebind.example.invalid/api');
		expect(await res.text()).toBe('safe');
		expect(lookupSpy).toHaveBeenCalledTimes(1);
		expect(capturedDispatcher).toBeInstanceOf(Agent);
	});

	it('rejects hostnames if any resolved DNS record is private or loopback', async () => {
		mockDnsLookup(() =>
			Promise.resolve([
				{ address: '93.184.216.34', family: 4 },
				{ address: '127.0.0.1', family: 4 }
			])
		);
		const fetchSpy = vi.spyOn(globalThis, 'fetch');

		await expect(safePublicFetch('https://dual-homed.example.invalid/')).rejects.toThrow(
			'Private or loopback URLs are not allowed'
		);
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('pins literal public IP URLs without calling DNS lookup', async () => {
		const lookupSpy = vi.spyOn(dns.promises, 'lookup');
		let capturedDispatcher: Agent | undefined;
		vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => {
			capturedDispatcher = getDispatcher(init);
			return Promise.resolve(new Response('literal-ok', { status: 200 }));
		});

		const res = await safePublicFetch('https://93.184.216.34/status');
		expect(await res.text()).toBe('literal-ok');
		expect(lookupSpy).not.toHaveBeenCalled();
		expect(capturedDispatcher).toBeInstanceOf(Agent);
	});

	it('re-pins each redirect hop to the new validated host IP and preserves redirect guards', async () => {
		const lookupSpy = mockDnsLookup((hostname) => {
			if (hostname === 'hop1.example.invalid') {
				return Promise.resolve([{ address: '93.184.216.34', family: 4 }]);
			}
			if (hostname === 'hop2.example.invalid') {
				return Promise.resolve([{ address: '93.184.216.35', family: 4 }]);
			}
			return Promise.reject(new Error(`Unexpected hostname: ${hostname}`));
		});

		const calls: Array<{ url: string; init?: RequestInit; dispatcher?: Agent }> = [];
		vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
			calls.push({ url: inputToUrl(input), init, dispatcher: getDispatcher(init) });
			if (calls.length === 1) {
				return Promise.resolve(
					new Response(null, {
						status: 302,
						headers: { location: 'https://hop2.example.invalid/final' }
					})
				);
			}
			return Promise.resolve(new Response('done', { status: 200 }));
		});

		const res = await safePublicFetch('https://hop1.example.invalid/start', {
			headers: { authorization: 'Bearer secret', cookie: 'sid=1', 'x-custom': 'keep' }
		});
		expect(await res.text()).toBe('done');
		expect(lookupSpy).toHaveBeenCalledTimes(2);
		expect(calls).toHaveLength(2);
		expect(calls[0].dispatcher).toBeInstanceOf(Agent);
		expect(calls[1].dispatcher).toBeInstanceOf(Agent);
		expect(calls[0].dispatcher).not.toBe(calls[1].dispatcher);
		expect(calls[0].dispatcher?.closed).toBe(true);

		const hop2Headers = new Headers(calls[1].init?.headers);
		expect(hop2Headers.get('authorization')).toBeNull();
		expect(hop2Headers.get('cookie')).toBeNull();
		expect(hop2Headers.get('x-custom')).toBe('keep');
	});

	it('rejects redirects whose target resolves to a private IP before fetching hop 2', async () => {
		mockDnsLookup((hostname) => {
			if (hostname === 'public.example.invalid') {
				return Promise.resolve([{ address: '93.184.216.34', family: 4 }]);
			}
			return Promise.resolve([{ address: '127.0.0.1', family: 4 }]);
		});

		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
			new Response(null, {
				status: 302,
				headers: { location: 'https://rebind-target.example.invalid/admin' }
			})
		);

		await expect(safePublicFetch('https://public.example.invalid/start')).rejects.toThrow(
			'Private or loopback redirect URLs are not allowed'
		);
		expect(fetchSpy).toHaveBeenCalledTimes(1);
	});

	it('destroys the per-hop agent when fetch throws', async () => {
		mockDnsLookup(() => Promise.resolve([{ address: '93.184.216.34', family: 4 }]));

		let capturedDispatcher: Agent | undefined;
		vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => {
			capturedDispatcher = getDispatcher(init);
			return Promise.reject(new Error('network failure'));
		});

		await expect(safePublicFetch('https://failing.example.invalid/')).rejects.toThrow(
			'network failure'
		);
		expect(capturedDispatcher).toBeInstanceOf(Agent);
		expect(capturedDispatcher?.destroyed).toBe(true);
	});
});
