import { sql, type Kysely } from 'kysely';
import { AssetType } from 'src/enum.js';
import type { DB } from 'src/schema/index.js';

export function assetsForMetadataExtraction(db: Kysely<DB>, force?: boolean) {
  return db
    .selectFrom('asset')
    .select('asset.id')
    .where('asset.deletedAt', 'is', null)
    .where('asset.isOffline', '=', false)
    .$if(!force, (qb) =>
      // A legacy asset can have extracted EXIF without a corresponding job-status record.
      // Optional tags (including GPS, orientation and camera model) can be absent on valid originals.
      qb
        .leftJoin('asset_job_status', 'asset_job_status.assetId', 'asset.id')
        .leftJoin('asset_exif', 'asset_exif.assetId', 'asset.id')
        .where('asset_job_status.metadataExtractedAt', 'is', null).where(sql<boolean>`(
          asset_exif."dateTimeOriginal" IS NOT NULL
          AND asset_exif."modifyDate" IS NOT NULL
          AND asset_exif."fileSizeInByte" > 0
          AND asset_exif."exifImageWidth" > 0
          AND asset_exif."exifImageHeight" > 0
          AND (asset.type = ${AssetType.Image} OR (asset.type = ${AssetType.Video} AND asset.duration > 0))
        ) IS NOT TRUE`),
    );
}
