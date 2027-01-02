import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

let warnedMissingEncryptionKey = false;

function getEncryptionKey(): Buffer {
	const raw = process.env.ENCRYPTION_KEY?.trim() || '';
	if (!raw) {
		if (process.env.NODE_ENV === 'production') {
			throw new Error('ENCRYPTION_KEY must be set in production');
		}
		if (!warnedMissingEncryptionKey && !process.env.VITEST) {
			warnedMissingEncryptionKey = true;
			console.warn(
				'[crypto] ENCRYPTION_KEY is not set; using a development-only key. Set ENCRYPTION_KEY before deploying or exposing this instance.'
			);
		}
		return createHash('sha256').update('fediscrobble-dev-only-ephemeral-key').digest();
	}
	return createHash('sha256').update(raw).digest();
}

export function encryptSecret(plaintext: string): string {
	if (!plaintext) return plaintext;
	const key = getEncryptionKey();
	const iv = randomBytes(12);
	const cipher = createCipheriv('aes-256-gcm', key, iv);
	const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
	const tag = cipher.getAuthTag();
	return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

const HEX_RE = /^[0-9a-f]+$/i;

export function decryptStrictSecret(encoded: string): string {
	if (!encoded || !encoded.startsWith('v1:')) {
		throw new Error('Encrypted value must use v1 format');
	}
	const parts = encoded.split(':');
	if (parts.length !== 4 || parts[0] !== 'v1') {
		throw new Error('Unsupported encrypted credential format');
	}
	if (
		parts[1].length !== 24 ||
		parts[2].length !== 32 ||
		parts[3].length === 0 ||
		parts[3].length % 2 !== 0 ||
		!HEX_RE.test(parts[1]) ||
		!HEX_RE.test(parts[2]) ||
		!HEX_RE.test(parts[3])
	) {
		throw new Error('Unsupported encrypted credential format');
	}
	const key = getEncryptionKey();
	const iv = Buffer.from(parts[1], 'hex');
	const tag = Buffer.from(parts[2], 'hex');
	const data = Buffer.from(parts[3], 'hex');
	const decipher = createDecipheriv('aes-256-gcm', key, iv);
	decipher.setAuthTag(tag);
	return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

export function decryptSecret(encoded: string): string {
	if (!encoded || !encoded.startsWith('v1:')) {
		return encoded;
	}
	return decryptStrictSecret(encoded);
}
