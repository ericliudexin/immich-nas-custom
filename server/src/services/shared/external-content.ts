import type { Stats } from 'node:fs';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { JobName } from 'src/enum.js';
import type { AssetRepository } from 'src/repositories/asset.repository.js';
import type { CryptoRepository } from 'src/repositories/crypto.repository.js';
import type { JobRepository } from 'src/repositories/job.repository.js';
import type { LibraryRepository } from 'src/repositories/library.repository.js';
import type { LoggingRepository } from 'src/repositories/logging.repository.js';
import type { StorageRepository } from 'src/repositories/storage.repository.js';
import { isInsideUploadRoot } from 'src/services/shared/upload-root.js';

function fileVersion(stat: Stats) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
}

export async function readFingerprint(
  path: string,
  before: Stats,
  crypto: CryptoRepository,
  storage: StorageRepository,
) {
  const version = fileVersion(before);
  const checksum = await crypto.hashFile(path);
  const after = await storage.stat(path);
  if (version !== fileVersion(after)) {
    throw new Error('File changed while computing its backup checksum');
  }
  return { externalContentChecksum: checksum, externalFileVersion: version };
}

export async function findExternalBackupMatches(
  auth: AuthDto,
  checksums: Buffer[],
  assetRepository: AssetRepository,
  storageRepository: StorageRepository,
  incomingPath?: string,
) {
  const matches = new Map<string, string>();
  if (auth.sharedLink || checksums.length === 0) {
    return matches;
  }
  const candidates = await assetRepository.getExternalBackupCandidates(auth.user.id, checksums);
  for (const candidate of candidates) {
    const key = candidate.externalContentChecksum?.toString('hex');
    if (
      !key ||
      matches.has(key) ||
      candidate.originalPath === incomingPath ||
      !isInsideUploadRoot(candidate.originalPath, candidate.uploadRoot)
    ) {
      continue;
    }
    const stat = await storageRepository.stat(candidate.originalPath).catch(() => null);
    if (stat && fileVersion(stat) === candidate.externalFileVersion) {
      matches.set(key, candidate.id);
    }
  }
  return matches;
}

export async function queueWatchedFile(
  library: { id: string; importPaths: string[]; exclusionPatterns: string[] },
  path: string,
  assetRepository: AssetRepository,
  jobRepository: JobRepository,
) {
  const existing = await assetRepository.getByLibraryIdAndOriginalPath(library.id, path);
  if (existing) {
    await jobRepository.queue({
      name: JobName.LibrarySyncAssets,
      data: {
        libraryId: library.id,
        assetIds: [existing.id],
        importPaths: library.importPaths,
        exclusionPatterns: library.exclusionPatterns,
        progressCounter: 1,
        totalAssets: 1,
      },
    });
    return;
  }
  const newPaths = await assetRepository.filterNewExternalAssetPaths(library.id, [path]);
  if (newPaths.length === 0) {
    return;
  }
  await jobRepository.queue({
    name: JobName.LibrarySyncFiles,
    data: { libraryId: library.id, paths: [path] },
  });
}

export async function refreshFingerprint(
  asset: { id: string; originalPath: string; externalFileVersion: string | null },
  stat: Stats | null,
  repositories: {
    crypto: CryptoRepository;
    storage: StorageRepository;
    library: LibraryRepository;
    logger: LoggingRepository;
  },
) {
  if (stat && fileVersion(stat) === asset.externalFileVersion) {
    return;
  }

  let fingerprint;
  if (stat) {
    try {
      fingerprint = await readFingerprint(asset.originalPath, stat, repositories.crypto, repositories.storage);
    } catch (error) {
      repositories.logger.warn(`Cannot index ${asset.originalPath}: ${error}`);
    }
  }
  if (fingerprint || asset.externalFileVersion) {
    await repositories.library.setFingerprint(
      asset.id,
      asset.originalPath,
      asset.externalFileVersion,
      fingerprint ?? { externalContentChecksum: null, externalFileVersion: null },
    );
  }
}
