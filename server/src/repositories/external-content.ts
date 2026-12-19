import type { ExpressionBuilder, Kysely } from 'kysely';
import { AssetStatus } from 'src/enum.js';
import type { DB } from 'src/schema/index.js';
import { asUuid } from 'src/utils/database.js';

export function getExternalBackupCandidates(db: Kysely<DB>, ownerId: string, checksums: Buffer[]) {
  return db
    .selectFrom('asset')
    .innerJoin('user', 'user.id', 'asset.ownerId')
    .select([
      'asset.id',
      'asset.originalPath',
      'asset.externalContentChecksum',
      'asset.externalFileVersion',
      'user.uploadRoot',
    ])
    .where('asset.ownerId', '=', ownerId)
    .where('asset.isExternal', '=', true)
    .where('asset.deletedAt', 'is', null)
    .where('asset.status', '=', AssetStatus.Active)
    .where('asset.isOffline', '=', false)
    .where('asset.externalContentChecksum', 'in', checksums)
    .orderBy('asset.id')
    .execute();
}

// A watched path can already be managed by the library owner.
export function indexedByLibraryOrOwner(libraryId: string) {
  return (eb: ExpressionBuilder<DB, 'asset'>) =>
    eb.or([
      eb('libraryId', '=', asUuid(libraryId)),
      eb.and([
        eb('libraryId', 'is', null),
        eb('ownerId', '=', eb.selectFrom('library').select('ownerId').where('id', '=', asUuid(libraryId))),
      ]),
    ]);
}

export type ExternalFingerprint = { externalContentChecksum: Buffer | null; externalFileVersion: string | null };

export async function setFingerprint(
  db: Kysely<DB>,
  id: string,
  path: string,
  previous: string | null,
  fingerprint: ExternalFingerprint,
) {
  await db
    .updateTable('asset')
    .set(fingerprint)
    .where('id', '=', id)
    .where('isExternal', '=', true)
    .where('originalPath', '=', path)
    .where('externalFileVersion', 'is not distinct from', previous)
    .execute();
}

export function updateWithUploadRoot<T>(db: Kysely<DB>, id: string, update: (tx: Kysely<DB>) => Promise<T>) {
  const updateUploadRoot = async (tx: Kysely<DB>) => {
    const user = await update(tx);
    // Reissue checksums for assets in both the previous and the new upload root.
    await tx
      .updateTable('asset')
      .set({ updatedAt: new Date() })
      .where('ownerId', '=', asUuid(id))
      .where('externalContentChecksum', 'is not', null)
      .execute();
    return user;
  };

  return db.isTransaction ? updateUploadRoot(db) : db.transaction().execute(updateUploadRoot);
}
