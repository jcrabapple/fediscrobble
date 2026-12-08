export function isPrivateHost(hostname: string): boolean {
	const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
	return (
		h === 'localhost' ||
		h.endsWith('.localhost') ||
		h.endsWith('.local') ||
		h === '::1' ||
		h === '::' ||
		h === '0.0.0.0' ||
		/^127\./.test(h) ||
		/^10\./.test(h) ||
		/^192\.168\./.test(h) ||
		/^169\.254\./.test(h) ||
		/^172\.(?:1[6-9]|2\d|3[01])\./.test(h) ||
		/^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h) ||
		/^f[cd][0-9a-f]{2}:/i.test(h) ||
		/^fe[89ab][0-9a-f]:/i.test(h) ||
		/^::ffff:(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|0\.)/.test(h)
	);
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
	if (isPrivateHost(parsed.hostname)) {
		throw new Error(`Private or loopback ${label}s are not allowed`);
	}
	return parsed;
}
