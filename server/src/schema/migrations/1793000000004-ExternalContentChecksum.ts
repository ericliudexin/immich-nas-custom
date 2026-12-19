import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE "asset" ADD COLUMN "externalContentChecksum" bytea, ADD COLUMN "externalFileVersion" character varying`.execute(db);
  await sql`CREATE INDEX "asset_owner_external_content_idx" ON "asset" ("ownerId", "externalContentChecksum") WHERE "externalContentChecksum" IS NOT NULL`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE "asset" DROP COLUMN "externalContentChecksum", DROP COLUMN "externalFileVersion"`.execute(db);
}
