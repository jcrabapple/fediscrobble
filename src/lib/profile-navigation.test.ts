import { describe, expect, it } from 'vitest';
import {
	getProfileBasePath,
	getProfileSectionTabs,
	isViewerProfilePath
} from './profile-navigation';

describe('getProfileBasePath', () => {
	it('preserves /@ prefix for local accounts when current path starts with /@', () => {
		expect(
			getProfileBasePath('/@alice/reports', {
				username: 'alice',
				handle: '@alice@example.com'
			})
		).toBe('/@alice');
	});

	it('uses /users/ prefix for local accounts when current path does not start with /@', () => {
		expect(
			getProfileBasePath('/users/alice/tags', {
				username: 'alice',
				handle: '@alice@example.com'
			})
		).toBe('/users/alice');
	});

	it('falls back to /@<handle> without duplicating leading @ for remote actors', () => {
		expect(
			getProfileBasePath('/users/bob@remote.example/reports', {
				username: null,
				handle: '@bob@remote.example'
			})
		).toBe('/@bob%40remote.example');
	});

	it('encodes special characters in usernames', () => {
		expect(
			getProfileBasePath('/@a.b+c/likes', {
				username: 'a.b+c',
				handle: '@a.b+c@example.com'
			})
		).toBe('/@a.b%2Bc');
	});
});

describe('getProfileSectionTabs', () => {
	it('returns all five profile sections in fixed order', () => {
		expect(getProfileSectionTabs('/@jcrabapple')).toEqual([
			{ id: 'profile', label: 'Profile', href: '/@jcrabapple' },
			{ id: 'likes', label: 'Likes', href: '/@jcrabapple/likes' },
			{ id: 'obsessions', label: 'Obsessions', href: '/@jcrabapple/obsessions' },
			{ id: 'reports', label: 'Reports', href: '/@jcrabapple/reports' },
			{ id: 'tags', label: 'Tags', href: '/@jcrabapple/tags' }
		]);
	});
});

describe('isViewerProfilePath', () => {
	it('matches root profile and all five listener subpaths under /users/ and /@', () => {
		const matchingPaths = [
			'/users/jcrabapple',
			'/users/jcrabapple/',
			'/users/jcrabapple/likes',
			'/users/jcrabapple/obsessions',
			'/users/jcrabapple/reports',
			'/users/jcrabapple/reports/2025',
			'/users/jcrabapple/tags',
			'/@jcrabapple',
			'/@jcrabapple/',
			'/@jcrabapple/likes',
			'/@jcrabapple/obsessions',
			'/@jcrabapple/reports',
			'/@jcrabapple/reports/2026',
			'/@jcrabapple/tags',
			'/USERS/JCrabapple/Reports/2024'
		];

		for (const path of matchingPaths) {
			expect(isViewerProfilePath(path, 'jcrabapple'), path).toBe(true);
		}
	});

	it('does not match other users, partial username prefixes, or unrelated routes', () => {
		const nonMatchingPaths = [
			'/',
			'/listens',
			'/settings',
			'/users/jcrabapple2',
			'/users/jcrabapple2/likes',
			'/@jcrabapple2/reports',
			'/users/otheruser/tags',
			'/users/jcrabapple/reports/not-a-year',
			'/users/jcrabapple/unknown'
		];

		for (const path of nonMatchingPaths) {
			expect(isViewerProfilePath(path, 'jcrabapple'), path).toBe(false);
		}
	});

	it('returns false when viewer username is missing', () => {
		expect(isViewerProfilePath('/users/jcrabapple', null)).toBe(false);
		expect(isViewerProfilePath('/@jcrabapple/likes', undefined)).toBe(false);
	});
});
