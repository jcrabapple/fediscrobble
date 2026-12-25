export const IMPORT_SOURCE_TABS = [
	{ id: 'files', label: 'Archive files' },
	{ id: 'api', label: 'Last.fm username API' }
] as const;

export type ImportMode = (typeof IMPORT_SOURCE_TABS)[number]['id'];

export function resolveImportTabKeydown(
	key: string,
	currentIndex: number,
	tabCount: number,
	isDisabled: boolean
): number | null {
	if (isDisabled || tabCount <= 0) return null;
	if (key === 'ArrowRight') return (currentIndex + 1) % tabCount;
	if (key === 'ArrowLeft') return (currentIndex - 1 + tabCount) % tabCount;
	if (key === 'Home') return 0;
	if (key === 'End') return tabCount - 1;
	return null;
}

export interface ImportReadinessSummary {
	playCount: number;
	batchCount: number;
	skippedCount: number;
}

export function formatImportReadinessAnnouncement({
	playCount,
	batchCount,
	skippedCount
}: ImportReadinessSummary): string {
	if (playCount <= 0) return '';
	const playLabel = playCount === 1 ? 'valid play' : 'valid plays';
	const batchLabel = batchCount === 1 ? 'batch' : 'batches';
	const skippedSuffix = skippedCount > 0 ? `, ${skippedCount.toLocaleString()} skipped` : '';
	return `Ready: ${playCount.toLocaleString()} ${playLabel} in ${batchCount.toLocaleString()} ${batchLabel}${skippedSuffix}.`;
}
