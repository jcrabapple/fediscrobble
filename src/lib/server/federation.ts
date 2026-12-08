import { createFederation, exportJwk, generateCryptoKeyPair, importJwk } from '@fedify/fedify';
import { Endpoints, Image, Person } from '@fedify/vocab';
import { SqliteKvStore, SqliteMessageQueue } from '@fedify/sqlite';
import { eq } from 'drizzle-orm';
import { db, fedifySqlite } from './db';
import { actors, localAccounts } from './db/schema';

export function getPublicOrigin(fallbackOrigin?: string): string {
	return (
		process.env.PUBLIC_ORIGIN ||
		fallbackOrigin ||
		'https://fediscrobble.snakepit.us'
	).replace(/\/+$/, '');
}

export const federation = createFederation<void>({
	kv: new SqliteKvStore(fedifySqlite),
	queue: new SqliteMessageQueue(fedifySqlite)
});

federation
	.setActorDispatcher('/users/{identifier}', async (ctx, identifier) => {
		const [row] = await db
			.select({
				actor: actors,
				account: localAccounts
			})
			.from(localAccounts)
			.innerJoin(actors, eq(localAccounts.actorId, actors.id))
			.where(eq(localAccounts.username, identifier))
			.limit(1);

		if (!row) return null;

		const keys = await ctx.getActorKeyPairs(identifier);
		return new Person({
			id: ctx.getActorUri(identifier),
			preferredUsername: row.account.username,
			name: row.actor.displayName || row.account.username,
			summary: row.actor.summary || `FediScrobble profile for ${row.actor.handle}`,
			url: new URL(`/users/${encodeURIComponent(identifier)}`, ctx.origin),
			inbox: ctx.getInboxUri(identifier),
			outbox: ctx.getOutboxUri(identifier),
			followers: ctx.getFollowersUri(identifier),
			endpoints: new Endpoints({
				sharedInbox: ctx.getInboxUri()
			}),
			icon: row.actor.avatarUrl ? new Image({ url: new URL(row.actor.avatarUrl) }) : undefined,
			publicKeys: keys.map((k) => k.cryptographicKey)
		});
	})
	.setKeyPairsDispatcher(async (_ctx, identifier) => {
		const [row] = await db
			.select({
				actor: actors,
				account: localAccounts
			})
			.from(localAccounts)
			.innerJoin(actors, eq(localAccounts.actorId, actors.id))
			.where(eq(localAccounts.username, identifier))
			.limit(1);

		if (!row) return [];

		if (
			row.actor.rsaPublicKeyJwk &&
			row.actor.rsaPrivateKeyJwk &&
			row.actor.ed25519PublicKeyJwk &&
			row.actor.ed25519PrivateKeyJwk
		) {
			return [
				{
					publicKey: await importJwk(JSON.parse(row.actor.rsaPublicKeyJwk) as JsonWebKey, 'public'),
					privateKey: await importJwk(
						JSON.parse(row.actor.rsaPrivateKeyJwk) as JsonWebKey,
						'private'
					)
				},
				{
					publicKey: await importJwk(
						JSON.parse(row.actor.ed25519PublicKeyJwk) as JsonWebKey,
						'public'
					),
					privateKey: await importJwk(
						JSON.parse(row.actor.ed25519PrivateKeyJwk) as JsonWebKey,
						'private'
					)
				}
			];
		}

		const rsa = await generateCryptoKeyPair('RSASSA-PKCS1-v1_5');
		const ed25519 = await generateCryptoKeyPair('Ed25519');

		await db
			.update(actors)
			.set({
				rsaPublicKeyJwk: JSON.stringify(await exportJwk(rsa.publicKey)),
				rsaPrivateKeyJwk: JSON.stringify(await exportJwk(rsa.privateKey)),
				ed25519PublicKeyJwk: JSON.stringify(await exportJwk(ed25519.publicKey)),
				ed25519PrivateKeyJwk: JSON.stringify(await exportJwk(ed25519.privateKey)),
				updatedAt: new Date()
			})
			.where(eq(actors.id, row.actor.id));

		return [rsa, ed25519];
	});

federation.setNodeInfoDispatcher('/nodeinfo/2.1', async () => {
	const accounts = await db.select({ actorId: localAccounts.actorId }).from(localAccounts);
	return {
		software: {
			name: 'fediscrobble',
			version: '0.1.0',
			homepage: new URL('https://fediscrobble.snakepit.us')
		},
		protocols: ['activitypub'],
		usage: {
			users: {
				total: accounts.length
			},
			localPosts: 0,
			localComments: 0
		},
		openRegistrations: true
	};
});

federation.setInboxListeners('/users/{identifier}/inbox', '/inbox');
