import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`CREATE INDEX "asset_owner_id_cover_idx" ON "asset" ("ownerId", "id")`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP INDEX "asset_owner_id_cover_idx"`.execute(db);
}
