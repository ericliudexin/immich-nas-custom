import { Kysely, sql } from 'kysely';

const name = 'index_asset_owner_external_content_idx';
const definition = JSON.stringify({
  type: 'index',
  name: 'asset_owner_external_content_idx',
  sql: 'CREATE INDEX "asset_owner_external_content_idx" ON "asset" ("ownerId", "externalContentChecksum") WHERE ("externalContentChecksum" IS NOT NULL);',
});

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`INSERT INTO "migration_overrides" ("name", "value") VALUES (${name}, ${definition}::jsonb)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DELETE FROM "migration_overrides" WHERE "name" = ${name}`.execute(db);
}
