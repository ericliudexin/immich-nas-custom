import { Kysely, sql } from 'kysely';
import { sep } from 'node:path';

export async function up(db: Kysely<unknown>): Promise<void> {
  // The asset update trigger gives these already indexed assets new mobile sync checkpoints.
  await sql`
    UPDATE asset
    SET "updatedAt" = asset."updatedAt"
    FROM "user" AS owner
    WHERE owner.id = asset."ownerId"
      AND asset."isExternal" AND NOT asset."isOffline" AND asset."deletedAt" IS NULL
      AND asset.status = 'active'
      AND asset."externalContentChecksum" IS NOT NULL AND asset."externalFileVersion" IS NOT NULL
      AND starts_with(asset."originalPath", rtrim(owner."uploadRoot", ${sep}) || ${sep})
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await up(db);
}
