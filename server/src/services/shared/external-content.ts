import type { Stats } from 'node:fs';
import type { CryptoRepository } from 'src/repositories/crypto.repository.js';
import type { StorageRepository } from 'src/repositories/storage.repository.js';

export function fileVersion(stat: Stats) {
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
