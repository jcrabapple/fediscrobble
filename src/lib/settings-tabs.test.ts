import { describe, expect, it } from 'vitest';
import { SETTINGS_TABS, parseSettingsTab } from './settings-tabs';

describe('parseSettingsTab', () => {
	it('accepts every allowlisted settings tab id', () => {
		for (const tab of SETTINGS_TABS) {
			expect(parseSettingsTab(tab.id)).toBe(tab.id);
		}
	});

	it('falls back to privacy for missing or invalid values', () => {
		expect(parseSettingsTab(null)).toBe('privacy');
		expect(parseSettingsTab(undefined)).toBe('privacy');
		expect(parseSettingsTab('')).toBe('privacy');
		expect(parseSettingsTab('unknown')).toBe('privacy');
		expect(parseSettingsTab('COLLAGE')).toBe('privacy');
		expect(parseSettingsTab('__proto__')).toBe('privacy');
	});
});
