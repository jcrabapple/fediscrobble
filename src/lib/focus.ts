import { tick } from 'svelte';

export function getNextDeleteFocusIndex(
	remainingLength: number,
	deletedIndex: number
): number | null {
	if (remainingLength <= 0) {
		return null;
	}
	if (deletedIndex < 0) {
		return 0;
	}
	return Math.min(deletedIndex, remainingLength - 1);
}

export function getNextDeleteFocusId(
	remainingItems: ReadonlyArray<{ id: string }>,
	deletedIndex: number
): string | null {
	const nextIndex = getNextDeleteFocusIndex(remainingItems.length, deletedIndex);
	return nextIndex === null ? null : remainingItems[nextIndex].id;
}

export interface FocusRegistry<T extends HTMLElement = HTMLElement> {
	get: (id: string) => T | undefined;
	set: (id: string, node: T) => void;
	delete: (id: string, node?: T) => void;
	register: (
		node: T,
		id: string
	) => {
		update(nextId: string): void;
		destroy(): void;
	};
	attach: (id: string) => (node: T) => () => void;
}

export function createFocusRegistry<T extends HTMLElement = HTMLElement>(): FocusRegistry<T> {
	const elements = new Map<string, T>();

	function set(id: string, node: T) {
		elements.set(id, node);
	}

	function remove(id: string, node?: T) {
		if (node === undefined || elements.get(id) === node) {
			elements.delete(id);
		}
	}

	function register(node: T, id: string) {
		let currentId = id;
		set(currentId, node);
		return {
			update(nextId: string) {
				if (nextId !== currentId) {
					remove(currentId, node);
					currentId = nextId;
					set(currentId, node);
				}
			},
			destroy() {
				remove(currentId, node);
			}
		};
	}

	function attach(id: string) {
		return (node: T) => {
			set(id, node);
			return () => {
				remove(id, node);
			};
		};
	}

	return {
		get(id: string) {
			return elements.get(id);
		},
		set,
		delete: remove,
		register,
		attach
	};
}

export interface FocusAfterRemovalOptions<T extends HTMLElement = HTMLElement> {
	remainingIds: ReadonlyArray<string>;
	deletedIndex: number;
	registry: Pick<FocusRegistry<T>, 'get'>;
	fallback?: HTMLElement | null | ReadonlyArray<HTMLElement | null | undefined>;
	waitForDom?: () => Promise<void>;
}

export async function focusAfterRemoval<T extends HTMLElement = HTMLElement>({
	remainingIds,
	deletedIndex,
	registry,
	fallback = null,
	waitForDom = tick
}: FocusAfterRemovalOptions<T>): Promise<HTMLElement | null> {
	await waitForDom();

	const nextIndex = getNextDeleteFocusIndex(remainingIds.length, deletedIndex);
	if (nextIndex !== null) {
		const nextEl = registry.get(remainingIds[nextIndex]);
		if (nextEl && nextEl.isConnected) {
			nextEl.focus();
			return nextEl;
		}
	}

	const fallbacks: ReadonlyArray<HTMLElement | null | undefined> = Array.isArray(fallback)
		? fallback
		: [fallback];
	for (const candidate of fallbacks) {
		if (candidate && candidate.isConnected) {
			candidate.focus();
			return candidate;
		}
	}

	return null;
}
