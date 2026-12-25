import { describe, expect, it } from 'vitest';
import { getNextDeleteFocusId, getNextDeleteFocusIndex } from './delete-focus';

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

	it('returns null when deleting the single remaining row leaves an empty list', () => {
		expect(getNextDeleteFocusIndex(0, 0)).toBeNull();
	});

	it('returns null for an empty list regardless of deletedIndex', () => {
		expect(getNextDeleteFocusIndex(0, -1)).toBeNull();
		expect(getNextDeleteFocusIndex(0, 3)).toBeNull();
	});

	it('clamps negative deletedIndex to 0 when rows remain', () => {
		expect(getNextDeleteFocusIndex(3, -1)).toBe(0);
	});
});

describe('getNextDeleteFocusId', () => {
	it('focuses the next row at the same index when deleting a middle row', () => {
		const remaining = [{ id: 'row-1' }, { id: 'row-3' }];
		expect(getNextDeleteFocusId(remaining, 1)).toBe('row-3');
	});

	it('focuses the previous row when deleting the last row', () => {
		const remaining = [{ id: 'row-1' }, { id: 'row-2' }];
		expect(getNextDeleteFocusId(remaining, 2)).toBe('row-2');
	});

	it('returns null when the single remaining row is deleted', () => {
		expect(getNextDeleteFocusId([], 0)).toBeNull();
	});

	it('returns null when the remaining list is empty', () => {
		expect(getNextDeleteFocusId([], 2)).toBeNull();
	});
});
