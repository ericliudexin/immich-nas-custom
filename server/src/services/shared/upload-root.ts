import { BadRequestException } from '@nestjs/common';
import path from 'node:path';
import { StorageCore } from 'src/cores/storage.core.js';
import { UploadFieldName } from 'src/dtos/asset-media.dto.js';
import { StorageFolder } from 'src/enum.js';
import type { StorageRepository } from 'src/repositories/storage.repository.js';
import type { UserRepository } from 'src/repositories/user.repository.js';
import { validateAbsoluteDir } from 'src/utils/path.js';

async function validateRoot(path: string, storageRepository: StorageRepository, error: string) {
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
) {
  if (fieldName !== UploadFieldName.PROFILE_DATA) {
    const user = await userRepository.get(userId, {});
    if (user?.uploadRoot) {
      await validateRoot(user.uploadRoot, storageRepository, 'Upload directory is unavailable');
      return user.uploadRoot;
    }
  }

  const folder =
    fieldName === UploadFieldName.PROFILE_DATA
      ? StorageCore.getFolderLocation(StorageFolder.Profile, userId)
      : StorageCore.getNestedFolder(StorageFolder.Upload, userId, uuid);
  storageRepository.mkdirSync(folder);
  return folder;
}

export function getTemplateRoot(
  originalPath: string,
  ownerId: string,
  storageLabel: string | null,
  uploadRoot?: string | null,
) {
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
