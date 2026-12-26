import { sql, type ExpressionBuilder } from 'kysely';
import { dirname, join, sep } from 'node:path';
import { AssetStatus } from 'src/enum.js';
import type { DB } from 'src/schema/index.js';
import { studentRoot } from 'src/utils/backup-path.js';

export function syncAssetChecksum(userId: string) {
  // The mobile backup query counts matching rows, so expose a content hash only once per owner.
  return sql<Buffer>`CASE WHEN asset."ownerId" = ${userId} AND ${indexedUploadRootAsset('asset')}
    AND NOT EXISTS (
      SELECT 1 FROM asset AS managed
      WHERE managed."ownerId" = asset."ownerId" AND managed."libraryId" IS NULL
        AND managed.checksum = asset."externalContentChecksum"
    )
    AND NOT EXISTS (
      SELECT 1 FROM asset AS reserved
      WHERE reserved."ownerId" = asset."ownerId" AND reserved."libraryId" = asset."libraryId"
        AND reserved.checksum = asset."externalContentChecksum" AND reserved.id <> asset.id
    )
    AND NOT EXISTS (
      SELECT 1 FROM asset AS candidate
      WHERE candidate."ownerId" = asset."ownerId"
        AND candidate."externalContentChecksum" = asset."externalContentChecksum"
        AND candidate.id < asset.id AND ${indexedUploadRootAsset('candidate')}
    )
    THEN asset."externalContentChecksum" ELSE asset.checksum END`.as('checksum');
}

function indexedUploadRootAsset(alias: 'asset' | 'candidate') {
  const column = (name: string) => sql.ref(`${alias}.${name}`);
  const root = studentRoot();
  const student = root
    ? sql`OR (rtrim("assetOwner"."uploadRoot", ${sep}) = ${join(dirname(root), 'photos')}
        AND starts_with(${column('originalPath')}, ${root + sep}))`
    : sql``;
  return sql<boolean>`${column('isExternal')} AND NOT ${column('isOffline')}
    AND ${column('deletedAt')} IS NULL AND ${column('status')} = ${AssetStatus.Active}
    AND ${column('externalContentChecksum')} IS NOT NULL AND ${column('externalFileVersion')} IS NOT NULL
    AND (starts_with(${column('originalPath')}, rtrim("assetOwner"."uploadRoot", ${sep}) || ${sep}) ${student})`;
}

export function eligibleFaceOwner(eb: ExpressionBuilder<DB, 'asset_face_audit'>, userId: string) {
  return (
    eb
      .selectFrom('user as owner')
      .innerJoinLateral(
        (eb) =>
          eb
            .selectFrom('asset')
            .select(sql.lit(1).as('matches'))
            .whereRef('asset.id', '=', 'asset_face_audit.assetId')
            .whereRef('asset.ownerId', '=', 'owner.id')
            // Keep both keys in the covering index lookup.
            .offset(0)
            .as('ownedAsset'),
        (join) => join.onTrue(),
      )
      .select('ownedAsset.matches')
      .where('owner.clusterGroupId', '=', (eb) =>
        eb.selectFrom('user').select('user.clusterGroupId').where('user.id', '=', userId),
      )
      // Memoize the membership check for repeated audit entries.
      .offset(0)
      .as('eligible')
  );
}
