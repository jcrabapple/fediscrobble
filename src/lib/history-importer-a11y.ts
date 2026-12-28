import { announceAssertive, announcePolite } from './announcer.svelte';

export const IMPORT_SOURCE_TABS = [
	{ id: 'files', label: 'Archive files' },
	{ id: 'api', label: 'Last.fm username API' }
] as const;

export type ImportMode = (typeof IMPORT_SOURCE_TABS)[number]['id'];
export type ImportRunState = 'idle' | 'parsing' | 'running' | 'paused' | 'completed' | 'cancelled';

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

export interface ImportStateAnnouncementOptions {
	mode?: ImportMode;
	detail?: string;
}

export interface ImportStateAnnouncement {
	message: string;
	priority: 'polite' | 'assertive';
}

export function formatImportStateAnnouncement(
	state: ImportRunState,
	options: ImportStateAnnouncementOptions = {}
): ImportStateAnnouncement | null {
	const detail = options.detail?.trim();
	switch (state) {
		case 'parsing':
			return {
				message: detail || 'Parsing archive files.',
				priority: 'polite'
			};
		case 'running':
			return {
				message:
					detail ||
					(options.mode === 'api'
						? 'Importing Last.fm listening history.'
						: 'Importing archive listening history.'),
				priority: 'polite'
			};
		case 'paused':
			return {
				message: detail || 'Import paused due to an error.',
				priority: 'assertive'
			};
		case 'cancelled':
			return {
				message: detail || 'Import cancelled.',
				priority: 'polite'
			};
		case 'completed':
			return {
				message: detail || 'Import completed.',
				priority: 'polite'
			};
		case 'idle':
		default:
			return null;
	}
}

export function announceImportStateTransition(
	state: ImportRunState,
	options: ImportStateAnnouncementOptions = {}
): string {
	const announcement = formatImportStateAnnouncement(state, options);
	if (!announcement) return '';
	if (announcement.priority === 'assertive') {
		announceAssertive(announcement.message);
	} else {
		announcePolite(announcement.message);
	}
	return announcement.message;
}
