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
