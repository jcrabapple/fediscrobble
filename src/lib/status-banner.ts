import { announceAssertive, announcePolite } from './announcer.svelte';

export type StatusBannerTone = 'success' | 'warning' | 'error';
export type StatusBannerVariant = 'inline' | 'box';

export interface StatusAnnouncementState {
	message: string;
	tone: StatusBannerTone;
	announceKey: string | number | undefined;
}

export function createStatusAnnouncementTracker() {
	let last: StatusAnnouncementState | null = null;

	return {
		announce(
			message: string | null | undefined,
			tone: StatusBannerTone,
			announceKey?: string | number
		): boolean {
			const text = message?.trim() ?? '';
			if (!text) {
				last = null;
				return false;
			}

			if (
				last !== null &&
				last.message === text &&
				last.tone === tone &&
				last.announceKey === announceKey
			) {
				return false;
			}

			last = { message: text, tone, announceKey };
			if (tone === 'error') {
				announceAssertive(text);
			} else {
				announcePolite(text);
			}
			return true;
		},
		reset(): void {
			last = null;
		}
	};
}
