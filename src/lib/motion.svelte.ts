export const MOTION_STORAGE_KEY = 'fs-motion';

export type MotionPreference = 'reduced' | 'full';

let reduced = $state(false);
let storedOverride = $state<MotionPreference | null>(null);

export const motion = {
	get reduced(): boolean {
		return reduced;
	},
	get override(): MotionPreference | null {
		return storedOverride;
	}
};

export function readStoredMotionPreference(): MotionPreference | null {
	if (typeof window === 'undefined') return null;
	try {
		const value = window.localStorage.getItem(MOTION_STORAGE_KEY);
		if (value === 'reduced' || value === 'full') {
			return value;
		}
		return null;
	} catch {
		return null;
	}
}

export function writeStoredMotionPreference(preference: MotionPreference): void {
	if (typeof window === 'undefined') return;
	try {
		window.localStorage.setItem(MOTION_STORAGE_KEY, preference);
	} catch {
		// Fall back to in-memory state when storage is unavailable
	}
}

export function readSystemReducedMotion(): boolean {
	if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
		return false;
	}
	return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function applyMotionAttribute(
	preference: MotionPreference | null,
	isReduced: boolean
): void {
	if (typeof document === 'undefined') return;
	const root = document.documentElement;
	if (isReduced) {
		root.dataset.motion = 'reduced';
	} else if (preference === 'full') {
		root.dataset.motion = 'full';
	} else {
		delete root.dataset.motion;
	}
}

export function initMotionPreference(): () => void {
	const stored = readStoredMotionPreference();
	storedOverride = stored;

	const systemReduced = readSystemReducedMotion();
	reduced = stored !== null ? stored === 'reduced' : systemReduced;
	applyMotionAttribute(stored, reduced);

	if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
		return () => {};
	}

	const mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
	const handleChange = (event: MediaQueryListEvent) => {
		if (storedOverride !== null) return;
		reduced = event.matches;
		applyMotionAttribute(null, reduced);
	};

	if (typeof mediaQuery.addEventListener === 'function') {
		mediaQuery.addEventListener('change', handleChange);
		return () => {
			mediaQuery.removeEventListener('change', handleChange);
		};
	}

	return () => {};
}

export function setMotionReduced(nextReduced: boolean): void {
	const preference: MotionPreference = nextReduced ? 'reduced' : 'full';
	storedOverride = preference;
	reduced = nextReduced;
	writeStoredMotionPreference(preference);
	applyMotionAttribute(preference, nextReduced);
}

export function toggleMotion(): boolean {
	const nextReduced = !reduced;
	setMotionReduced(nextReduced);
	return nextReduced;
}

export function resetMotionState(): void {
	reduced = false;
	storedOverride = null;
	if (typeof document !== 'undefined') {
		delete document.documentElement.dataset.motion;
	}
}
