import { describe, expect, it, vi } from 'vitest';
import {
	createFocusRegistry,
	focusAfterRemoval,
	getNextDeleteFocusId,
	getNextDeleteFocusIndex
} from './focus';

function createMockElement(connected = true) {
	const focus = vi.fn();
	const el = {
		isConnected: connected,
		focus
	} as unknown as HTMLButtonElement;
	return { el, focus };
}

describe('getNextDeleteFocusIndex', () => {
	it('returns the same index when a middle row is deleted', () => {
		expect(getNextDeleteFocusIndex(2, 1)).toBe(1);
		expect(getNextDeleteFocusIndex(4, 2)).toBe(2);
	});

	it('returns 0 when the first row is deleted and rows remain', () => {
		expect(getNextDeleteFocusIndex(2, 0)).toBe(0);
	});

	it('returns the previous index when the last row is deleted', () => {
		expect(getNextDeleteFocusIndex(2, 2)).toBe(1);
		expect(getNextDeleteFocusIndex(1, 1)).toBe(0);
	});

	it('returns null when the remaining list is empty', () => {
		expect(getNextDeleteFocusIndex(0, 0)).toBeNull();
		expect(getNextDeleteFocusIndex(0, -1)).toBeNull();
		expect(getNextDeleteFocusIndex(0, 3)).toBeNull();
	});

	it('clamps negative deletedIndex to 0 when rows remain', () => {
		expect(getNextDeleteFocusIndex(3, -1)).toBe(0);
	});
});

describe('getNextDeleteFocusId', () => {
	it('returns the next item id when deleting a middle item', () => {
		expect(getNextDeleteFocusId([{ id: 'a' }, { id: 'c' }], 1)).toBe('c');
	});

	it('returns the previous item id when deleting the last item', () => {
		expect(getNextDeleteFocusId([{ id: 'a' }, { id: 'b' }], 2)).toBe('b');
	});

	it('returns null when no items remain', () => {
		expect(getNextDeleteFocusId([], 0)).toBeNull();
	});
});

describe('createFocusRegistry', () => {
	it('registers, updates, and unregisters elements via the Svelte action', () => {
		const registry = createFocusRegistry<HTMLButtonElement>();
		const { el } = createMockElement();

		const action = registry.register(el, 'item-1');
		expect(registry.get('item-1')).toBe(el);

		action.update('item-2');
		expect(registry.get('item-1')).toBeUndefined();
		expect(registry.get('item-2')).toBe(el);

		action.destroy();
		expect(registry.get('item-2')).toBeUndefined();
	});

	it('does not delete a newer node registered under the same id on destroy', () => {
		const registry = createFocusRegistry<HTMLButtonElement>();
		const { el: oldEl } = createMockElement();
		const { el: newEl } = createMockElement();

		const oldAction = registry.register(oldEl, 'item-1');
		registry.register(newEl, 'item-1');
		oldAction.destroy();

		expect(registry.get('item-1')).toBe(newEl);
	});

	it('registers and cleans up elements via attach()', () => {
		const registry = createFocusRegistry<HTMLButtonElement>();
		const { el } = createMockElement();

		const cleanup = registry.attach('row-1')(el);
		expect(registry.get('row-1')).toBe(el);

		cleanup();
		expect(registry.get('row-1')).toBeUndefined();
	});
});

describe('focusAfterRemoval', () => {
	it('awaits DOM update and focuses the next remaining element', async () => {
		const registry = createFocusRegistry<HTMLButtonElement>();
		const a = createMockElement(true);
		const c = createMockElement(true);
		const heading = createMockElement(true);
		registry.set('a', a.el);
		registry.set('c', c.el);

		const waitForDom = vi.fn().mockResolvedValue(undefined);
		const focused = await focusAfterRemoval({
			remainingIds: ['a', 'c'],
			deletedIndex: 1,
			registry,
			fallback: heading.el,
			waitForDom
		});

		expect(waitForDom).toHaveBeenCalledTimes(1);
		expect(focused).toBe(c.el);
		expect(c.focus).toHaveBeenCalledTimes(1);
		expect(heading.focus).not.toHaveBeenCalled();
	});

	it('focuses the previous remaining element when the last item is removed', async () => {
		const registry = createFocusRegistry<HTMLButtonElement>();
		const a = createMockElement(true);
		const b = createMockElement(true);
		registry.set('a', a.el);
		registry.set('b', b.el);

		const focused = await focusAfterRemoval({
			remainingIds: ['a', 'b'],
			deletedIndex: 2,
			registry,
			waitForDom: async () => {}
		});

		expect(focused).toBe(b.el);
		expect(b.focus).toHaveBeenCalledTimes(1);
	});

	it('falls back to a connected heading when the list becomes empty', async () => {
		const registry = createFocusRegistry<HTMLButtonElement>();
		const heading = createMockElement(true);

		const focused = await focusAfterRemoval({
			remainingIds: [],
			deletedIndex: 0,
			registry,
			fallback: heading.el,
			waitForDom: async () => {}
		});

		expect(focused).toBe(heading.el);
		expect(heading.focus).toHaveBeenCalledTimes(1);
	});

	it('skips disconnected target elements and falls back to the first connected fallback', async () => {
		const registry = createFocusRegistry<HTMLButtonElement>();
		const disconnectedNext = createMockElement(false);
		const disconnectedHeading = createMockElement(false);
		const backupHeading = createMockElement(true);
		registry.set('next', disconnectedNext.el);

		const focused = await focusAfterRemoval({
			remainingIds: ['next'],
			deletedIndex: 0,
			registry,
			fallback: [disconnectedHeading.el, backupHeading.el],
			waitForDom: async () => {}
		});

		expect(disconnectedNext.focus).not.toHaveBeenCalled();
		expect(disconnectedHeading.focus).not.toHaveBeenCalled();
		expect(focused).toBe(backupHeading.el);
		expect(backupHeading.focus).toHaveBeenCalledTimes(1);
	});

	it('returns null when neither target nor fallback is connected', async () => {
		const registry = createFocusRegistry<HTMLButtonElement>();
		const disconnectedHeading = createMockElement(false);

		const focused = await focusAfterRemoval({
			remainingIds: [],
			deletedIndex: 0,
			registry,
			fallback: disconnectedHeading.el,
			waitForDom: async () => {}
		});

		expect(focused).toBeNull();
		expect(disconnectedHeading.focus).not.toHaveBeenCalled();
	});
});
