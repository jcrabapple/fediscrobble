export const SETTINGS_TABS = [
	{ id: 'privacy', label: 'Privacy & players' },
	{ id: 'collage', label: 'Collage & digest' },
	{ id: 'embeds', label: 'Pills & embeds' },
	{ id: 'portability', label: 'Import & export' },
	{ id: 'streaming', label: 'Streaming sync' },
	{ id: 'bridges', label: 'Bridges & migration' },
	{ id: 'rules', label: 'Rules & hygiene' }
] as const;

export type SettingsTab = (typeof SETTINGS_TABS)[number]['id'];

const VALID_SETTINGS_TABS = new Set<string>(SETTINGS_TABS.map((tab) => tab.id));

export function parseSettingsTab(raw: string | null | undefined): SettingsTab {
	if (raw && VALID_SETTINGS_TABS.has(raw)) {
		return raw as SettingsTab;
	}
	return 'privacy';
}
