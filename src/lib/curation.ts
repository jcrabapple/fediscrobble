export type CurationEntityType = 'album' | 'track' | 'artist';
export type CurationSearchScope = 'me' | 'global';

export interface CatalogEntitySelection {
	type: CurationEntityType;
	title: string;
	artist?: string;
	album?: string;
	releaseId?: string;
	coverUrl?: string | null;
	plays?: number;
	url?: string;
}
