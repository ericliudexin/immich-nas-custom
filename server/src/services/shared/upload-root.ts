import { BadRequestException } from '@nestjs/common';
import path from 'node:path';
import { StorageCore } from 'src/cores/storage.core.js';
import { UploadFieldName } from 'src/dtos/asset-media.dto.js';
import { StorageFolder } from 'src/enum.js';
import type { StorageRepository } from 'src/repositories/storage.repository.js';
import type { UserRepository } from 'src/repositories/user.repository.js';
import { isDatedUploadPath, usesDatedUploads } from 'src/services/shared/dated-upload.js';
import { validateAbsoluteDir } from 'src/utils/path.js';

export async function validateRoot(path: string, storageRepository: StorageRepository, error: string) {
  const { isValid, message } = await validateAbsoluteDir({ path, storageRepository, requireWrite: true });
  if (!isValid) {
    throw new BadRequestException(`${error}: ${message}`);
  }
}

export async function uploadRootUpdate(
  requested: string | null | undefined,
  current: string | null | undefined,
  storageRepository: StorageRepository,
) {
  const uploadRoot = requested === '' ? null : requested;
  if (uploadRoot === undefined || uploadRoot === current) {
    return {};
  }
  if (uploadRoot) {
    await validateRoot(uploadRoot, storageRepository, 'Invalid upload root');
  }
  return { uploadRoot };
}

export async function getUploadFolder(
  userId: string,
  fieldName: UploadFieldName,
  uuid: string,
  userRepository: UserRepository,
  storageRepository: StorageRepository,
  useManagedStaging = false,
) {
  if (fieldName !== UploadFieldName.PROFILE_DATA) {
    const user = await userRepository.get(userId, {});
    if (user?.uploadRoot) {
      await validateRoot(user.uploadRoot, storageRepository, 'Upload directory is unavailable');
      if (!useManagedStaging) {
        return user.uploadRoot;
      }
    }
  }

  const folder =
    fieldName === UploadFieldName.PROFILE_DATA
      ? StorageCore.getFolderLocation(StorageFolder.Profile, userId)
      : StorageCore.getNestedFolder(StorageFolder.Upload, userId, uuid);
  storageRepository.mkdirSync(folder);
  return folder;
}

export type TemplateLocation = {
  storageLabel: string | null;
  uploadRoot?: string | null;
  skipDatedUploads?: boolean;
};

export function getTemplateLocation(
  user: { storageLabel?: string | null; uploadRoot?: string | null } | undefined,
  template?: { enabled: boolean; template: string },
): TemplateLocation {
  return {
    storageLabel: user?.storageLabel || null,
    uploadRoot: user?.uploadRoot,
    // Only the single-asset job preserves the path chosen at upload time.
    skipDatedUploads: template && usesDatedUploads(template),
  };
}

export function getTemplateRoot(
  { originalPath, ownerId }: { originalPath: string; ownerId: string },
  { storageLabel, uploadRoot, skipDatedUploads }: TemplateLocation,
) {
  if (skipDatedUploads && isDatedUploadPath(originalPath, uploadRoot)) {
    return;
  }

  if (StorageCore.isImmichPath(originalPath)) {
    return StorageCore.getLibraryFolder({ id: ownerId, storageLabel });
  }

  if (isInsideUploadRoot(originalPath, uploadRoot)) {
    return uploadRoot;
  }
}

export function isInsideUploadRoot(originalPath: string, uploadRoot?: string | null): uploadRoot is string {
  if (!uploadRoot || !path.isAbsolute(uploadRoot) || !path.isAbsolute(originalPath)) {
    return false;
  }
  const relative = path.relative(uploadRoot, originalPath);
  return !!relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}
