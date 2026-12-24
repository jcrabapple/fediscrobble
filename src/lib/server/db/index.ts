import { drizzle } from 'drizzle-orm/better-sqlite3';
import Database from 'better-sqlite3';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import * as schema from './schema';

const dbPath = process.env.DATABASE_URL || './data/fediscrobble.db';

if (dbPath !== ':memory:') {
	mkdirSync(dirname(dbPath), { recursive: true });
}

const client = new Database(dbPath);
client.pragma('busy_timeout = 5000');
client.pragma('journal_mode = WAL');
client.pragma('synchronous = NORMAL');
client.pragma('foreign_keys = ON');

export const db = drizzle(client, { schema });

export const fedifySqlite = new DatabaseSync(dbPath);
fedifySqlite.exec(
	'PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;'
);

let closed = false;

export function closeDatabases(): void {
	if (closed) return;
	closed = true;

	try {
		client.pragma('wal_checkpoint(TRUNCATE)');
	} catch {
		// Best-effort WAL checkpoint during shutdown
	}

	try {
		client.close();
	} catch {
		// Ignore close errors during shutdown
	}

	try {
		fedifySqlite.close();
	} catch {
		// Ignore close errors during shutdown
	}
}
