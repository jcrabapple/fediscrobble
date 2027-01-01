export type ProfileSectionId = 'profile' | 'likes' | 'obsessions' | 'reports' | 'tags';

export interface ProfileSectionTab {
	id: ProfileSectionId;
	label: string;
	href: string;
}

export interface ProfilePathInput {
	username?: string | null;
	handle: string;
}

const VIEWER_PROFILE_SUBPATHS = new Set(['', '/likes', '/obsessions', '/reports', '/tags']);
const YEAR_REPORT_SUBPATH_RE = /^\/reports\/\d{4}$/;

/**
 * Compute the canonical base path for a listener's profile routes, preserving
 * the `/@<identifier>` prefix when the current URL starts with `/@` (or when
 * the actor is remote and has no local username) and using `/users/<username>`
 * otherwise.
 */
export function getProfileBasePath(pathname: string, profile: ProfilePathInput): string {
	const username = profile.username?.trim();
	if (username) {
		const encodedUsername = encodeURIComponent(username);
		return pathname.startsWith('/@') ? `/@${encodedUsername}` : `/users/${encodedUsername}`;
	}

	const normalizedHandle = profile.handle.trim().replace(/^@+/, '');
	return `/@${encodeURIComponent(normalizedHandle)}`;
}

/**
 * Return the five listener profile section tabs in fixed order.
 */
export function getProfileSectionTabs(basePath: string): ProfileSectionTab[] {
	return [
		{ id: 'profile', label: 'Profile', href: basePath },
		{ id: 'likes', label: 'Likes', href: `${basePath}/likes` },
		{ id: 'obsessions', label: 'Obsessions', href: `${basePath}/obsessions` },
		{ id: 'reports', label: 'Reports', href: `${basePath}/reports` },
		{ id: 'tags', label: 'Tags', href: `${basePath}/tags` }
	];
}

/**
 * Check whether `pathname` belongs to the signed-in viewer's own profile routes
 * (root profile, `/likes`, `/obsessions`, `/reports`, `/reports/<year>`, and
 * `/tags`) under either `/users/<username>` or `/@<username>`.
 */
export function isViewerProfilePath(
	pathname: string,
	username: string | null | undefined
): boolean {
	if (!username) return false;
	const encoded = encodeURIComponent(username).toLowerCase();
	const normalized = pathname.toLowerCase().replace(/\/+$/, '') || '/';
	const prefixes = [`/users/${encoded}`, `/@${encoded}`];

	for (const prefix of prefixes) {
		if (!normalized.startsWith(prefix)) continue;
		const rest = normalized.slice(prefix.length);
		if (VIEWER_PROFILE_SUBPATHS.has(rest) || YEAR_REPORT_SUBPATH_RE.test(rest)) {
			return true;
		}
	}

	return false;
}
