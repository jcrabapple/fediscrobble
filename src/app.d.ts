import type { actors, localAccounts } from '#lib/server/db/schema';

type ActorRow = typeof actors.$inferSelect;
type LocalAccountRow = typeof localAccounts.$inferSelect;

declare global {
	namespace App {
		interface Locals {
			user: {
				actor: ActorRow;
				account: LocalAccountRow;
			} | null;
		}
	}
}

export {};
