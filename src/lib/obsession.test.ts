import { describe, expect, it } from 'vitest';
import {
	formatObsessionDateRange,
	formatObsessionRemaining,
	formatObsessionVisibility,
	isFeaturedMirrorOfObsession,
	isSameObsessionTrack
} from './obsession';

describe('obsession helpers', () => {
	it('formats remaining countdown in days, hours, minutes, and expired states', () => {
		const now = Date.UTC(2026, 11, 20, 12, 0, 0);
		expect(formatObsessionRemaining(new Date(now + 5 * 24 * 3600 * 1000).toISOString(), now)).toBe(
			'5 days left'
		);
		expect(formatObsessionRemaining(new Date(now + 24 * 3600 * 1000).toISOString(), now)).toBe(
			'1 day left'
		);
		expect(formatObsessionRemaining(new Date(now + 6 * 3600 * 1000).toISOString(), now)).toBe(
			'6 hours left'
		);
		expect(formatObsessionRemaining(new Date(now + 30 * 60 * 1000).toISOString(), now)).toBe(
			'30 mins left'
		);
		expect(formatObsessionRemaining(new Date(now - 1000).toISOString(), now)).toBe('Expired');
	});

	it('formats visibility labels clearly', () => {
		expect(formatObsessionVisibility('public')).toBe('Public');
		expect(formatObsessionVisibility('unlisted')).toBe('Unlisted');
		expect(formatObsessionVisibility('followers')).toBe('Followers only');
	});

	it('formats completed and ended-early date ranges accurately', () => {
		const now = Date.UTC(2026, 11, 25, 0, 0, 0);
		const completed = formatObsessionDateRange(
			'2026-12-12T00:00:00.000Z',
			'2026-12-19T00:00:00.000Z',
			null,
			now
		);
		expect(completed.dateRange).toBe('Dec 12 – Dec 19');
		expect(completed.durationLabel).toBe('7 days');
		expect(completed.endedEarly).toBe(false);

		const endedEarly = formatObsessionDateRange(
			'2026-11-14T00:00:00.000Z',
			'2026-11-21T00:00:00.000Z',
			'2026-11-18T00:00:00.000Z',
			now
		);
		expect(endedEarly.dateRange).toBe('Nov 14 – Nov 18');
		expect(endedEarly.durationLabel).toBe('4 days');
		expect(endedEarly.endedEarly).toBe(true);

		// When a naturally expired obsession is stamped endedAt later during replacement, clamp to expiresAt
		const expiredThenReplaced = formatObsessionDateRange(
			'2026-12-01T00:00:00.000Z',
			'2026-12-08T00:00:00.000Z',
			'2026-12-28T00:00:00.000Z',
			now
		);
		expect(expiredThenReplaced.dateRange).toBe('Dec 1 – Dec 8');
		expect(expiredThenReplaced.durationLabel).toBe('7 days');
		expect(expiredThenReplaced.endedEarly).toBe(false);
	});

	it('matches same obsession tracks case-insensitively and whitespace-insensitively', () => {
		expect(
			isSameObsessionTrack(
				{ artist: 'Radiohead', track: 'Jigsaw Falling Into Place' },
				{ artist: '  radiohead ', track: 'jigsaw   falling into place' }
			)
		).toBe(true);
		expect(
			isSameObsessionTrack(
				{ artist: 'Radiohead', track: 'Jigsaw Falling Into Place' },
				{ artist: 'Radiohead', track: 'Reckoner' }
			)
		).toBe(false);
	});

	it('detects when a featured pin mirrors an active obsession without flagging manual pins', () => {
		const obsession = {
			track: 'Jigsaw Falling Into Place',
			artist: 'Radiohead',
			reason: 'Late-night drive staple'
		};

		expect(
			isFeaturedMirrorOfObsession(
				{
					type: 'track',
					title: 'Jigsaw Falling Into Place',
					subtitle: 'Radiohead — Late-night drive staple'
				},
				obsession
			)
		).toBe(true);

		expect(
			isFeaturedMirrorOfObsession(
				{
					type: 'track',
					title: 'Jigsaw Falling Into Place',
					subtitle: 'Radiohead'
				},
				obsession
			)
		).toBe(true);

		expect(
			isFeaturedMirrorOfObsession(
				{
					type: 'album',
					title: 'In Rainbows',
					subtitle: 'Radiohead'
				},
				obsession
			)
		).toBe(false);
	});
});
