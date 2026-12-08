import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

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

export const localAccounts = sqliteTable('local_accounts', {
	actorId: text('actor_id')
		.primaryKey()
		.references(() => actors.id, { onDelete: 'cascade' }),
	username: text('username').notNull().unique(),
	instanceDomain: text('instance_domain').notNull(),
	mastodonActorUri: text('mastodon_actor_uri').notNull().unique(),
	accessToken: text('access_token').notNull(),
	scrobbleTokenHash: text('scrobble_token_hash'),
	defaultVisibility: text('default_visibility').notNull().default('public'),
	prefsJson: text('prefs_json').notNull().default('{}'),
	createdAt: integer('created_at', { mode: 'timestamp_ms' })
		.notNull()
		.$defaultFn(() => new Date())
});

export const oauthApps = sqliteTable('oauth_apps', {
	instanceDomain: text('instance_domain').primaryKey(),
	redirectUri: text('redirect_uri').notNull().default(''),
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
	expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull()
});

export const sessions = sqliteTable('sessions', {
	id: text('id').primaryKey(),
	actorId: text('actor_id')
		.notNull()
		.references(() => actors.id, { onDelete: 'cascade' }),
	expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull()
});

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
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date())
	},
	(table) => [uniqueIndex('ap_follows_pair_idx').on(table.followerActorId, table.targetActorId)]
);

export const relaySubscriptions = sqliteTable('relay_subscriptions', {
	id: text('id')
		.primaryKey()
		.$defaultFn(() => crypto.randomUUID()),
	relayUri: text('relay_uri').notNull().unique(),
	inboxUri: text('inbox_uri').notNull(),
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
		customCoverUrl: text('custom_cover_url'),
		artworkCheckedAt: integer('artwork_checked_at', { mode: 'timestamp_ms' }),
		metadataJson: text('metadata_json').notNull().default('{}')
	},
	(table) => [uniqueIndex('releases_norm_idx').on(table.normalizedKey)]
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
		normalizedTrackKey: text('normalized_track_key').notNull(),
		durationMs: integer('duration_ms'),
		visibility: text('visibility').notNull().default('public'),
		source: text('source').notNull().default('listenbrainz'),
		listenedAt: integer('listened_at', { mode: 'timestamp_ms' }).notNull(),
		apActivityUri: text('ap_activity_uri')
	},
	(table) => [
		index('scrobbles_actor_time_idx').on(table.actorId, table.listenedAt),
		index('scrobbles_dedup_idx').on(table.actorId, table.normalizedTrackKey, table.listenedAt),
		index('scrobbles_ap_uri_idx').on(table.apActivityUri)
	]
);

export const nowPlaying = sqliteTable('now_playing', {
	actorId: text('actor_id')
		.primaryKey()
		.references(() => actors.id, { onDelete: 'cascade' }),
	trackName: text('track_name').notNull(),
	artistName: text('artist_name').notNull(),
	albumName: text('album_name').notNull().default(''),
	coverUrl: text('cover_url'),
	expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull()
});
