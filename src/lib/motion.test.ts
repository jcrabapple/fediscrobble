import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	MOTION_STORAGE_KEY,
	initMotionPreference,
	motion,
	resetMotionState,
	setMotionReduced,
	toggleMotion
} from './motion.svelte.ts';

interface FakeStorage {
	getItem: (key: string) => string | null;
	setItem: (key: string, value: string) => void;
	removeItem: (key: string) => void;
}

function createFakeBrowser(options: {
	systemReduced?: boolean;
	initialStorage?: Record<string, string>;
	throwOnStorage?: boolean;
}) {
	const store = new Map<string, string>(Object.entries(options.initialStorage ?? {}));
	const listeners = new Set<(event: MediaQueryListEvent) => void>();
	let matches = options.systemReduced ?? false;

	const localStorage: FakeStorage = {
		getItem(key: string) {
			if (options.throwOnStorage) throw new Error('Storage blocked');
			return store.get(key) ?? null;
		},
		setItem(key: string, value: string) {
			if (options.throwOnStorage) throw new Error('Storage blocked');
			store.set(key, value);
		},
		removeItem(key: string) {
			if (options.throwOnStorage) throw new Error('Storage blocked');
			store.delete(key);
		}
	};

	const matchMedia = vi.fn(() => ({
		get matches() {
			return matches;
		},
		media: '(prefers-reduced-motion: reduce)',
		addEventListener(_type: string, listener: (event: MediaQueryListEvent) => void) {
			listeners.add(listener);
		},
		removeEventListener(_type: string, listener: (event: MediaQueryListEvent) => void) {
			listeners.delete(listener);
		}
	}));

	const dataset: Record<string, string | undefined> = {};

	vi.stubGlobal('window', { localStorage, matchMedia });
	vi.stubGlobal('document', { documentElement: { dataset } });

	return {
		store,
		dataset,
		emitSystemChange(nextMatches: boolean) {
			matches = nextMatches;
			for (const listener of listeners) {
				listener({ matches: nextMatches } as MediaQueryListEvent);
			}
		}
	};
}

describe('motion preference', () => {
	beforeEach(() => {
		resetMotionState();
	});

	afterEach(() => {
		resetMotionState();
		vi.unstubAllGlobals();
	});

	it('defaults to full motion when OS reduced motion is off and no preference is stored', () => {
		const env = createFakeBrowser({ systemReduced: false });
		const cleanup = initMotionPreference();

		expect(motion.reduced).toBe(false);
		expect(motion.override).toBeNull();
		expect(env.dataset.motion).toBeUndefined();

		cleanup();
	});

	it('defaults to reduced motion when OS prefers-reduced-motion is enabled', () => {
		const env = createFakeBrowser({ systemReduced: true });
		const cleanup = initMotionPreference();

		expect(motion.reduced).toBe(true);
		expect(motion.override).toBeNull();
		expect(env.dataset.motion).toBe('reduced');

		cleanup();
	});

	it('respects stored reduced preference even when OS prefers-reduced-motion is off', () => {
		const env = createFakeBrowser({
			systemReduced: false,
			initialStorage: { [MOTION_STORAGE_KEY]: 'reduced' }
		});
		const cleanup = initMotionPreference();

		expect(motion.reduced).toBe(true);
		expect(motion.override).toBe('reduced');
		expect(env.dataset.motion).toBe('reduced');

		cleanup();
	});

	it('allows opting back into full motion when OS prefers-reduced-motion is enabled', () => {
		const env = createFakeBrowser({ systemReduced: true });
		const cleanup = initMotionPreference();

		expect(motion.reduced).toBe(true);
		const next = toggleMotion();

		expect(next).toBe(false);
		expect(motion.reduced).toBe(false);
		expect(motion.override).toBe('full');
		expect(env.store.get(MOTION_STORAGE_KEY)).toBe('full');
		expect(env.dataset.motion).toBe('full');

		cleanup();
	});

	it('persists reduced and full choices across toggles', () => {
		const env = createFakeBrowser({ systemReduced: false });
		const cleanup = initMotionPreference();

		expect(toggleMotion()).toBe(true);
		expect(motion.reduced).toBe(true);
		expect(env.store.get(MOTION_STORAGE_KEY)).toBe('reduced');
		expect(env.dataset.motion).toBe('reduced');

		expect(toggleMotion()).toBe(false);
		expect(motion.reduced).toBe(false);
		expect(env.store.get(MOTION_STORAGE_KEY)).toBe('full');
		expect(env.dataset.motion).toBe('full');

		cleanup();
	});

	it('falls back to in-memory state when localStorage throws', () => {
		const env = createFakeBrowser({ systemReduced: false, throwOnStorage: true });
		const cleanup = initMotionPreference();

		expect(motion.reduced).toBe(false);
		expect(() => setMotionReduced(true)).not.toThrow();
		expect(motion.reduced).toBe(true);
		expect(env.dataset.motion).toBe('reduced');

		expect(() => toggleMotion()).not.toThrow();
		expect(motion.reduced).toBe(false);
		expect(env.dataset.motion).toBe('full');

		cleanup();
	});

	it('follows OS matchMedia changes only when no explicit override is set', () => {
		const env = createFakeBrowser({ systemReduced: false });
		const cleanup = initMotionPreference();

		env.emitSystemChange(true);
		expect(motion.reduced).toBe(true);
		expect(env.dataset.motion).toBe('reduced');

		setMotionReduced(false);
		env.emitSystemChange(true);
		expect(motion.reduced).toBe(false);
		expect(env.dataset.motion).toBe('full');

		cleanup();
	});
});
