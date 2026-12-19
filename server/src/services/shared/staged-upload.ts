import { BadRequestException } from '@nestjs/common';
import type { Insertable } from 'kysely';
import { DateTime } from 'luxon';
import { AssetMediaStatus } from 'src/dtos/asset-media-response.dto.js';
import { DatabaseLock } from 'src/enum.js';
import type { AssetRepository } from 'src/repositories/asset.repository.js';
import type { DatabaseRepository } from 'src/repositories/database.repository.js';
import type { LoggingRepository } from 'src/repositories/logging.repository.js';
import type { MetadataRepository } from 'src/repositories/metadata.repository.js';
import type { StorageRepository } from 'src/repositories/storage.repository.js';
import type { AssetTable } from 'src/schema/tables/asset.table.js';
import { firstDateTime } from 'src/services/metadata.service.js';
import { publishDatedUpload } from 'src/services/shared/dated-upload.js';
import type { UploadFile } from 'src/types.js';

export async function uploadCaptureDate(
  file: UploadFile,
  sidecarFile: UploadFile | undefined,
  fileCreatedAt: Date,
  metadata: MetadataRepository,
) {
  const sidecarTags = sidecarFile && (await metadata.readTags(sidecarFile.originalPath));
  const dateTag =
    (sidecarTags && firstDateTime(sidecarTags)) ?? firstDateTime(await metadata.readTags(file.originalPath));
  const capturedAt = dateTag?.dateTime.toDateTime();
  const date = capturedAt?.isValid ? capturedAt : DateTime.fromJSDate(fileCreatedAt);
  if (!date.isValid) {
    throw new BadRequestException('Invalid capture date for upload');
  }

  return date;
}

type UploadInput = Insertable<AssetTable> & { ownerId: string; fileCreatedAt: Date };

/** Track both locations until the upload and all its follow-up work succeed. */
export class StagedUpload {
  readonly stagedPaths: (string | undefined)[];

  constructor(
    public file: UploadFile,
    public sidecarFile?: UploadFile,
  ) {
    this.stagedPaths = [file.originalPath, sidecarFile?.originalPath];
  }

  get cleanupPaths() {
    return [...new Set([...this.stagedPaths, this.file.originalPath, this.sidecarFile?.originalPath])];
  }

  async create(
    input: UploadInput,
    root: string | null | undefined,
    repositories: { asset: AssetRepository; database: DatabaseRepository; metadata: MetadataRepository },
  ) {
    if (!root) {
      return { status: AssetMediaStatus.CREATED as const, asset: await repositories.asset.create(input) };
    }

    const { file, sidecarFile } = this;
    const date = await uploadCaptureDate(file, sidecarFile, input.fileCreatedAt, repositories.metadata);

    return repositories.database.withLock(DatabaseLock.StorageTemplateMigration, async () => {
      const existing = await repositories.asset.getUploadAssetIdByChecksum(input.ownerId, file.checksum);
      if (existing) {
        return { status: AssetMediaStatus.DUPLICATE as const, id: existing };
      }

      const { originalPath, sidecarPath } = await publishDatedUpload(root, date, file, sidecarFile);
      this.file = { ...file, originalPath };
      if (sidecarFile && sidecarPath) {
        this.sidecarFile = { ...sidecarFile, originalPath: sidecarPath };
      }
      const asset = await repositories.asset.create({ ...input, originalPath });
      return { status: AssetMediaStatus.CREATED as const, asset };
    });
  }

  async removeStagedFiles(storage: StorageRepository, logger: LoggingRepository) {
    if (this.file.originalPath === this.stagedPaths[0]) {
      return;
    }
    const paths = this.stagedPaths.filter((staged): staged is string => !!staged);
    const cleanup = await Promise.allSettled(paths.map((staged) => storage.unlink(staged)));
    if (cleanup.some(({ status }) => status === 'rejected')) {
      logger.warn('Could not remove all staged files after a dated upload');
    }
  }
}
