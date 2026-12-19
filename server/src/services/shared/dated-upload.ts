import { DateTime } from 'luxon';
import { constants } from 'node:fs';
import { copyFile, link, mkdir, realpath, stat, unlink, utimes } from 'node:fs/promises';
import path from 'node:path';
import type { UploadFile } from 'src/types.js';
import { getFilenameExtension } from 'src/utils/file.js';

const datedTemplate = '{{y}}/{{MM}}/{{y}}-{{MM}}-{{dd}} {{HH}}.{{mm}}.{{ss}}';

export const usesDatedUploads = (config: { enabled: boolean; template: string }) =>
  config.enabled && config.template === datedTemplate;

export function isDatedUploadPath(originalPath: string, root?: string | null) {
  if (!root || !path.isAbsolute(originalPath)) {
    return false;
  }
  const [year, month, filename, ...rest] = path.relative(root, originalPath).split(path.sep);
  return (
    rest.length === 0 &&
    /^\d{4}$/.test(year) &&
    /^(0[1-9]|1[0-2])$/.test(month) &&
    new RegExp(`^${year}-${month}-\\d{2} \\d{2}\\.\\d{2}\\.\\d{2}(?:\\+\\d+)?\\.[a-z0-9]+$`, 'i').test(filename)
  );
}

async function ensureChildDirectory(parent: string, name: string) {
  const directory = path.join(parent, name);
  await mkdir(directory, { recursive: true });
  if ((await realpath(directory)) !== directory) {
    throw new Error('Dated upload directories must not be symbolic links');
  }
  return directory;
}

async function linkUpload(source: UploadFile, destination: string) {
  try {
    await link(source.originalPath, destination);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') {
      throw error;
    }

    const temporary = path.join(path.dirname(destination), `.immich-${source.uuid}.part`);
    await copyFile(source.originalPath, temporary, constants.COPYFILE_EXCL);
    try {
      const { atime, mtime } = await stat(source.originalPath);
      if ((await stat(temporary)).size !== source.size) {
        throw new Error('Incomplete file copy while publishing upload');
      }
      await utimes(temporary, atime, mtime);
      await link(temporary, destination);
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  }
}

export async function publishRootUpload(root: string, file: UploadFile, sidecar?: UploadFile) {
  const originalPath = path.join(root, path.basename(file.originalPath));
  const sidecarPath = sidecar ? originalPath + '.xmp' : undefined;
  if (sidecar && sidecarPath) {
    await linkUpload(sidecar, sidecarPath);
  }
  try {
    await linkUpload(file, originalPath);
    return { originalPath, sidecarPath };
  } catch (error) {
    if (sidecarPath) {
      await unlink(sidecarPath);
    }
    throw error;
  }
}

export async function publishDatedUpload(
  root: string,
  date: DateTime,
  file: UploadFile,
  sidecar?: UploadFile,
): Promise<{ originalPath: string; sidecarPath?: string }> {
  const actualRoot = await realpath(root);
  const year = await ensureChildDirectory(actualRoot, date.toFormat('yyyy'));
  const month = await ensureChildDirectory(year, date.toFormat('MM'));
  const extension = getFilenameExtension(file.originalPath).toLowerCase();
  const name = date.toFormat('yyyy-MM-dd HH.mm.ss');

  for (let suffix = 0; ; suffix++) {
    const filename = suffix === 0 ? name : `${name}+${suffix}`;
    const sidecarDestination = path.join(month, `${filename}${extension}.xmp`);
    const destination = path.join(month, `${filename}${extension}`);
    let linkedSidecar = false;
    try {
      if (sidecar) {
        await linkUpload(sidecar, sidecarDestination);
        linkedSidecar = true;
      }
      await linkUpload(file, destination);
      return {
        originalPath: path.join(root, path.relative(actualRoot, destination)),
        sidecarPath: linkedSidecar ? path.join(root, path.relative(actualRoot, sidecarDestination)) : undefined,
      };
    } catch (error) {
      if (linkedSidecar) {
        await unlink(sidecarDestination);
      }
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error;
      }
    }
  }
}
