import { blob, index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const actors = sqliteTable(
	'actors',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		uri: text('uri').notNull().unique(),
		handle: text('handle').notNull(),
		displayName: text('display_name').notNull().default(''),
		summary: text('summary').notNull().default(''),
		avatarUrl: text('avatar_url'),
		isLocal: integer('is_local', { mode: 'boolean' }).notNull().default(false),
		inboxUri: text('inbox_uri'),
		sharedInboxUri: text('shared_inbox_uri'),
		featuredItemJson: text('featured_item_json'),
		alsoKnownAsJson: text('also_known_as_json'),
		movedToUri: text('moved_to_uri'),
		rsaPublicKeyJwk: text('rsa_public_key_jwk'),
		rsaPrivateKeyJwk: text('rsa_private_key_jwk'),
		ed25519PublicKeyJwk: text('ed25519_public_key_jwk'),
		ed25519PrivateKeyJwk: text('ed25519_private_key_jwk'),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date())
	},
	(table) => [index('actors_handle_idx').on(table.handle)]
);

export const localAccounts = sqliteTable(
	'local_accounts',
	{
		actorId: text('actor_id')
			.primaryKey()
			.references(() => actors.id, { onDelete: 'cascade' }),
		username: text('username').notNull().unique(),
		instanceDomain: text('instance_domain').notNull(),
		mastodonAccountId: text('mastodon_account_id'),
		mastodonActorUri: text('mastodon_actor_uri').notNull().unique(),
		accessToken: text('access_token').notNull(),
		scrobbleTokenHash: text('scrobble_token_hash'),
		defaultVisibility: text('default_visibility').notNull().default('public'),
		requireFollowApproval: integer('require_follow_approval', { mode: 'boolean' })
			.notNull()
			.default(false),
		prefsJson: text('prefs_json').notNull().default('{}'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date())
	},
	(table) => [uniqueIndex('local_accounts_token_hash_idx').on(table.scrobbleTokenHash)]
);

export const oauthApps = sqliteTable('oauth_apps', {
	instanceDomain: text('instance_domain').primaryKey(),
	redirectUri: text('redirect_uri').notNull().default(''),
	scopes: text('scopes').notNull().default(''),
	clientId: text('client_id').notNull(),
	clientSecret: text('client_secret').notNull(),
	createdAt: integer('created_at', { mode: 'timestamp_ms' })
		.notNull()
		.$defaultFn(() => new Date())
});

export const oauthStates = sqliteTable('oauth_states', {
	state: text('state').primaryKey(),
	instanceDomain: text('instance_domain').notNull(),
	redirectUri: text('redirect_uri').notNull(),
	mobileRedirectUri: text('mobile_redirect_uri'),
	mobileCodeChallenge: text('mobile_code_challenge'),
	mobileState: text('mobile_state'),
	expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull()
});

export const apiTokens = sqliteTable(
	'api_tokens',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		actorId: text('actor_id')
			.notNull()
			.references(() => actors.id, { onDelete: 'cascade' }),
		tokenHash: text('token_hash').notNull(),
		name: text('name').notNull().default('Mobile device'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date()),
		lastUsedAt: integer('last_used_at', { mode: 'timestamp_ms' })
	},
	(table) => [
		uniqueIndex('api_tokens_hash_idx').on(table.tokenHash),
		index('api_tokens_actor_idx').on(table.actorId)
	]
);

export const mobileAuthCodes = sqliteTable(
	'mobile_auth_codes',
	{
		codeHash: text('code_hash').primaryKey(),
		actorId: text('actor_id')
			.notNull()
			.references(() => actors.id, { onDelete: 'cascade' }),
		codeChallenge: text('code_challenge').notNull(),
		redirectUri: text('redirect_uri').notNull(),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull()
	},
	(table) => [index('mobile_auth_codes_expires_idx').on(table.expiresAt)]
);

export const sessions = sqliteTable(
	'sessions',
	{
		id: text('id').primaryKey(),
		actorId: text('actor_id')
			.notNull()
			.references(() => actors.id, { onDelete: 'cascade' }),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull()
	},
	(table) => [
		index('sessions_actor_idx').on(table.actorId),
		index('sessions_expires_idx').on(table.expiresAt)
	]
);

export const apFollows = sqliteTable(
	'ap_follows',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		followerActorId: text('follower_actor_id')
			.notNull()
			.references(() => actors.id, { onDelete: 'cascade' }),
		targetActorId: text('target_actor_id')
			.notNull()
			.references(() => actors.id, { onDelete: 'cascade' }),
		state: text('state').notNull().default('accepted'),
		followActivityUri: text('follow_activity_uri'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date())
	},
	(table) => [
		uniqueIndex('ap_follows_pair_idx').on(table.followerActorId, table.targetActorId),
		index('ap_follows_target_state_idx').on(table.targetActorId, table.state),
		index('ap_follows_activity_uri_idx').on(table.followActivityUri)
	]
);

export const relaySubscriptions = sqliteTable('relay_subscriptions', {
	id: text('id')
		.primaryKey()
		.$defaultFn(() => crypto.randomUUID()),
	relayUri: text('relay_uri').notNull().unique(),
	inboxUri: text('inbox_uri').notNull(),
	state: text('state').notNull().default('accepted'),
	enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
	createdAt: integer('created_at', { mode: 'timestamp_ms' })
		.notNull()
		.$defaultFn(() => new Date())
});

export const releases = sqliteTable(
	'releases',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		mbid: text('mbid'),
		artistName: text('artist_name').notNull(),
		albumName: text('album_name').notNull(),
		normalizedKey: text('normalized_key').notNull(),
		releaseYear: integer('release_year'),
		coverUrl: text('cover_url'),
		artworkCheckedAt: integer('artwork_checked_at', { mode: 'timestamp_ms' }),
		metadataJson: text('metadata_json').notNull().default('{}')
	},
	(table) => [
		uniqueIndex('releases_norm_idx').on(table.normalizedKey),
		index('releases_mbid_idx').on(table.mbid)
	]
);

export const scrobbles = sqliteTable(
	'scrobbles',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		actorId: text('actor_id')
			.notNull()
			.references(() => actors.id, { onDelete: 'cascade' }),
		releaseId: text('release_id').references(() => releases.id, { onDelete: 'set null' }),
		trackName: text('track_name').notNull(),
		artistName: text('artist_name').notNull(),
		albumName: text('album_name').notNull().default(''),
		normalizedArtistKey: text('normalized_artist_key').notNull().default(''),
		normalizedTrackKey: text('normalized_track_key').notNull(),
		recordingMbid: text('recording_mbid'),
		trackMbId: text('track_mbid'),
		albumArtist: text('album_artist'),
		artistMbidsJson: text('artist_mbids_json'),
		isrc: text('isrc'),
		originUrl: text('origin_url'),
		mediaPlayer: text('media_player'),
		durationMs: integer('duration_ms'),
		visibility: text('visibility').notNull().default('public'),
		source: text('source').notNull().default('listenbrainz'),
		listenedAt: integer('listened_at', { mode: 'timestamp_ms' }).notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' }),
		apActivityUri: text('ap_activity_uri'),
		atprotoUri: text('atproto_uri'),
		atprotoAlphaUri: text('atproto_alpha_uri')
	},
	(table) => [
		index('scrobbles_actor_time_idx').on(table.actorId, table.listenedAt),
		index('scrobbles_actor_vis_time_idx').on(table.actorId, table.visibility, table.listenedAt),
		index('scrobbles_actor_vis_artist_time_idx').on(
			table.actorId,
			table.visibility,
			table.normalizedArtistKey,
			table.listenedAt
		),
		index('scrobbles_actor_vis_release_time_idx').on(
			table.actorId,
			table.visibility,
			table.releaseId,
			table.listenedAt
		),
		index('scrobbles_actor_vis_track_time_idx').on(
			table.actorId,
			table.visibility,
			table.normalizedTrackKey,
			table.listenedAt
		),
		index('scrobbles_actor_vis_release_idx').on(table.actorId, table.visibility, table.releaseId),
		index('scrobbles_dedup_idx').on(table.actorId, table.normalizedTrackKey, table.listenedAt),
		index('scrobbles_vis_time_idx').on(table.visibility, table.listenedAt),
		index('scrobbles_vis_artist_time_idx').on(
			table.visibility,
			table.normalizedArtistKey,
			table.listenedAt
		),
		index('scrobbles_vis_track_time_idx').on(
			table.visibility,
			table.normalizedTrackKey,
			table.listenedAt
		),
		index('scrobbles_vis_release_time_idx').on(table.visibility, table.releaseId, table.listenedAt),
		index('scrobbles_release_idx').on(table.releaseId),
		index('scrobbles_actor_rec_mbid_idx').on(table.actorId, table.recordingMbid),
		index('scrobbles_isrc_idx').on(table.isrc),
		uniqueIndex('scrobbles_ap_uri_idx').on(table.apActivityUri),
		uniqueIndex('scrobbles_atproto_uri_idx').on(table.atprotoUri),
		uniqueIndex('scrobbles_atproto_alpha_uri_idx').on(table.atprotoAlphaUri)
	]
);

export const nowPlaying = sqliteTable('now_playing', {
	actorId: text('actor_id')
		.primaryKey()
		.references(() => actors.id, { onDelete: 'cascade' }),
	releaseId: text('release_id').references(() => releases.id, { onDelete: 'set null' }),
	trackName: text('track_name').notNull(),
	artistName: text('artist_name').notNull(),
	albumName: text('album_name').notNull().default(''),
	coverUrl: text('cover_url'),
	visibility: text('visibility').notNull().default('public'),
	expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull()
});

export const rotationItems = sqliteTable(
	'rotation_items',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		actorId: text('actor_id')
			.notNull()
			.references(() => actors.id, { onDelete: 'cascade' }),
		releaseId: text('release_id').references(() => releases.id, { onDelete: 'set null' }),
		entitySource: text('entity_source'), // 'catalog' | 'custom' | null (legacy)
		artistName: text('artist_name').notNull(),
		albumName: text('album_name').notNull(),
		coverUrl: text('cover_url'),
		note: text('note').notNull().default(''),
		position: integer('position').notNull().default(0),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date())
	},
	(table) => [index('rotation_items_actor_pos_idx').on(table.actorId, table.position)]
);

export const mirrors = sqliteTable(
	'mirrors',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		actorId: text('actor_id')
			.notNull()
			.references(() => actors.id, { onDelete: 'cascade' }),
		provider: text('provider').notNull(), // 'atproto' | 'lastfm' | 'listenbrainz' | 'spotify'
		handle: text('handle').notNull().default(''),
		pdsUrl: text('pds_url').notNull().default(''),
		did: text('did').notNull().default(''),
		credentialsEnc: text('credentials_enc').notNull().default(''),
		authMode: text('auth_mode').notNull().default('app_password'), // 'oauth' | 'app_password'
		oauthAccessTokenEnc: text('oauth_access_token_enc'),
		oauthRefreshTokenEnc: text('oauth_refresh_token_enc'),
		oauthDpopKeyEnc: text('oauth_dpop_key_enc'),
		oauthIssuer: text('oauth_issuer'),
		oauthTokenEndpoint: text('oauth_token_endpoint'),
		oauthRevocationEndpoint: text('oauth_revocation_endpoint'),
		oauthTokenExpiresAt: integer('oauth_token_expires_at', { mode: 'timestamp_ms' }),
		oauthDpopNonce: text('oauth_dpop_nonce'),
		oauthAsDpopNonce: text('oauth_as_dpop_nonce'),
		syncOutbound: integer('sync_outbound', { mode: 'boolean' }).notNull().default(false),
		syncInbound: integer('sync_inbound', { mode: 'boolean' }).notNull().default(true),
		watermarkAt: integer('watermark_at', { mode: 'timestamp_ms' }),
		enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
		lastSyncAt: integer('last_sync_at', { mode: 'timestamp_ms' }),
		lastError: text('last_error'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date())
	},
	(table) => [uniqueIndex('mirrors_actor_provider_idx').on(table.actorId, table.provider)]
);

export const lastfmSessions = sqliteTable(
	'lastfm_sessions',
	{
		keyHash: text('key_hash').primaryKey(),
		actorId: text('actor_id')
			.notNull()
			.references(() => actors.id, { onDelete: 'cascade' }),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date())
	},
	(table) => [index('lastfm_sessions_actor_idx').on(table.actorId)]
);

export const trackFeedback = sqliteTable(
	'track_feedback',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		actorId: text('actor_id')
			.notNull()
			.references(() => actors.id, { onDelete: 'cascade' }),
		releaseId: text('release_id').references(() => releases.id, { onDelete: 'set null' }),
		normalizedTrackKey: text('normalized_track_key').notNull(),
		trackName: text('track_name').notNull(),
		artistName: text('artist_name').notNull(),
		albumName: text('album_name').notNull().default(''),
		durationMs: integer('duration_ms'),
		recordingMbid: text('recording_mbid'),
		recordingMsid: text('recording_msid').notNull(),
		releaseMbid: text('release_mbid'),
		score: integer('score').notNull().default(1),
		visibility: text('visibility').notNull().default('public'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date())
	},
	(table) => [
		uniqueIndex('track_feedback_actor_track_idx').on(table.actorId, table.normalizedTrackKey),
		index('track_feedback_actor_created_idx').on(table.actorId, table.createdAt),
		index('track_feedback_actor_score_created_idx').on(table.actorId, table.score, table.createdAt),
		index('track_feedback_actor_msid_idx').on(table.actorId, table.recordingMsid),
		index('track_feedback_actor_mbid_idx').on(table.actorId, table.recordingMbid)
	]
);

export const apNotes = sqliteTable(
	'ap_notes',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		actorId: text('actor_id')
			.notNull()
			.references(() => actors.id, { onDelete: 'cascade' }),
		contentHtml: text('content_html').notNull(),
		attachmentUrl: text('attachment_url'),
		attachmentMediaType: text('attachment_media_type'),
		attachmentAlt: text('attachment_alt'),
		visibility: text('visibility').notNull().default('public'),
		publishedAt: integer('published_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date())
	},
	(table) => [index('ap_notes_actor_published_idx').on(table.actorId, table.publishedAt)]
);

export const collageSnapshots = sqliteTable(
	'collage_snapshots',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		actorId: text('actor_id')
			.notNull()
			.references(() => actors.id, { onDelete: 'cascade' }),
		png: blob('png', { mode: 'buffer' }).notNull(),
		altText: text('alt_text').notNull().default(''),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date())
	},
	(table) => [index('collage_snapshots_actor_created_idx').on(table.actorId, table.createdAt)]
);

export const entityMetadata = sqliteTable(
	'entity_metadata',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		entityType: text('entity_type').notNull(), // 'artist' | 'album' | 'track'
		normalizedKey: text('normalized_key').notNull(), // artistKey | artistKey::albumKey | artistKey::trackKey
		displayName: text('display_name').notNull(),
		secondaryName: text('secondary_name').notNull().default(''), // artistName for album/track
		mbid: text('mbid'), // artist MBID, release-group MBID, or recording MBID
		summary: text('summary'), // Plain text excerpt, <= 1200 chars, stripped HTML
		summarySource: text('summary_source'), // 'wikipedia' | 'musicbrainz' | null
		summaryUrl: text('summary_url'), // Canonical attribution link (https:// only)
		imageUrl: text('image_url'), // Sanitized https:// image URL
		externalUrlsJson: text('external_urls_json').notNull().default('{}'),
		mbTagsJson: text('mb_tags_json').notNull().default('[]'), // JSON string[] of MB community tags
		fetchedAt: integer('fetched_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date()),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull()
	},
	(table) => [
		uniqueIndex('entity_metadata_type_key_idx').on(table.entityType, table.normalizedKey),
		index('entity_metadata_mbid_idx').on(table.mbid)
	]
);

export const userTags = sqliteTable(
	'user_tags',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		actorId: text('actor_id')
			.notNull()
			.references(() => actors.id, { onDelete: 'cascade' }),
		entityType: text('entity_type').notNull(), // 'artist' | 'album' | 'track'
		normalizedEntityKey: text('normalized_entity_key').notNull(),
		entityArtistName: text('entity_artist_name').notNull(),
		entityName: text('entity_name').notNull(),
		tag: text('tag').notNull(),
		normalizedTag: text('normalized_tag').notNull(),
		visibility: text('visibility').notNull().default('public'), // 'public' | 'unlisted' | 'followers'
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date())
	},
	(table) => [
		uniqueIndex('user_tags_actor_entity_tag_idx').on(
			table.actorId,
			table.entityType,
			table.normalizedEntityKey,
			table.normalizedTag
		),
		index('user_tags_entity_vis_idx').on(
			table.entityType,
			table.normalizedEntityKey,
			table.visibility
		),
		index('user_tags_norm_tag_vis_idx').on(table.normalizedTag, table.visibility),
		index('user_tags_actor_vis_tag_idx').on(table.actorId, table.visibility, table.normalizedTag)
	]
);

export const editRules = sqliteTable(
	'edit_rules',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		actorId: text('actor_id')
			.notNull()
			.references(() => actors.id, { onDelete: 'cascade' }),
		kind: text('kind').notNull(), // 'exact' | 'regex'
		name: text('name').notNull().default(''),
		enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
		priority: integer('priority').notNull().default(100),
		matchArtist: text('match_artist'),
		matchTrack: text('match_track'),
		matchAlbum: text('match_album'),
		regexPattern: text('regex_pattern'),
		regexFlags: text('regex_flags').notNull().default('i'),
		regexFieldsJson: text('regex_fields_json').notNull().default('["track","album"]'),
		extractMode: integer('extract_mode', { mode: 'boolean' }).notNull().default(false),
		extractSourceField: text('extract_source_field').notNull().default('track'),
		stopAfterMatch: integer('stop_after_match', { mode: 'boolean' }).notNull().default(false),
		replaceArtist: text('replace_artist'),
		replaceTrack: text('replace_track'),
		replaceAlbum: text('replace_album'),
		replaceAlbumArtist: text('replace_album_artist'),
		matchCount: integer('match_count').notNull().default(0),
		lastMatchedAt: integer('last_matched_at', { mode: 'timestamp_ms' }),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date()),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date())
	},
	(table) => [
		index('edit_rules_actor_enabled_prio_idx').on(table.actorId, table.enabled, table.priority),
		index('edit_rules_actor_exact_idx').on(
			table.actorId,
			table.kind,
			table.matchArtist,
			table.matchTrack
		)
	]
);

export const obsessions = sqliteTable(
	'obsessions',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		actorId: text('actor_id')
			.notNull()
			.references(() => actors.id, { onDelete: 'cascade' }),
		trackName: text('track_name').notNull(),
		artistName: text('artist_name').notNull(),
		albumName: text('album_name').notNull().default(''),
		normalizedTrackKey: text('normalized_track_key').notNull(),
		releaseId: text('release_id').references(() => releases.id, { onDelete: 'set null' }),
		recordingMbid: text('recording_mbid'),
		reason: text('reason').notNull().default(''),
		visibility: text('visibility').notNull().default('public'),
		startedAt: integer('started_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date()),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		endedAt: integer('ended_at', { mode: 'timestamp_ms' })
	},
	(table) => [
		index('obsessions_actor_started_idx').on(table.actorId, table.startedAt),
		index('obsessions_track_vis_idx').on(table.normalizedTrackKey, table.visibility)
	]
);

export const systemMeta = sqliteTable('system_meta', {
	key: text('key').primaryKey(),
	value: text('value').notNull(),
	updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
		.notNull()
		.$defaultFn(() => new Date())
});
