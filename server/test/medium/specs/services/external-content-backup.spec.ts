import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ChecksumAlgorithm, JobName } from 'src/enum.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AssetJobRepository } from 'src/repositories/asset-job.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { JobRepository } from 'src/repositories/job.repository.js';
import { LibraryRepository } from 'src/repositories/library.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { SyncRepository } from 'src/repositories/sync.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { AssetMediaService } from 'src/services/asset-media.service.js';
import { LibraryService } from 'src/services/library.service.js';
import { mediumFactory, newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

it('backfills legacy paths, syncs file hashes before upload and invalidates replaced or missing copies', async () => {
  const database = await getKyselyDB();
  const root = await mkdtemp(path.join(tmpdir(), 'immich-backup-test-'));
  try {
    const { sut: libraryService, ctx } = newMediumService(LibraryService, {
      database,
      real: [
        AssetRepository,
        AssetJobRepository,
        CryptoRepository,
        StorageRepository,
        LibraryRepository,
        UserRepository,
      ],
      mock: [JobRepository, EventRepository, LoggingRepository],
    });
    ctx.getMock(JobRepository).queueAll.mockResolvedValue();
    ctx.getMock(EventRepository).emit.mockResolvedValue();
    const { sut: media, ctx: mediaCtx } = newMediumService(AssetMediaService, {
      database,
      real: [AccessRepository, AssetRepository, StorageRepository],
      mock: [JobRepository, LoggingRepository],
    });
    const { user } = await ctx.newUser({ uploadRoot: root });
    const { user: other } = await ctx.newUser();
    const auth = factory.auth({ user: { id: user.id } });
    const library = await ctx
      .get(LibraryRepository)
      .create({ ownerId: user.id, name: 'photos', importPaths: [root], exclusionPatterns: [] });
    const first = path.join(root, 'first.jpg');
    const copy = path.join(root, 'another-name.jpg');
    const bytes = Buffer.from('same file contents');
    const hash = createHash('sha1').update(bytes).digest();
    await writeFile(first, bytes);
    await writeFile(copy, bytes);
    const { result: legacy } = await ctx.newAsset({
      ownerId: user.id,
      libraryId: library.id,
      isExternal: true,
      originalPath: first,
      checksumAlgorithm: ChecksumAlgorithm.sha1Path,
      checksum: createHash('sha1')
        .update('path:' + first)
        .digest(),
    });
    const scan = (assetIds: string[]) =>
      libraryService.handleSyncAssets({
        libraryId: library.id,
        importPaths: [root],
        exclusionPatterns: [],
        assetIds,
        progressCounter: 1,
        totalAssets: assetIds.length,
      });
    const sync = () =>
      Array.fromAsync(
        ctx.get(SyncRepository).asset.getUpserts({ userId: user.id, nowId: 'ffffffff-ffff-ffff-ffff-ffffffffffff' }),
      );
    await scan([legacy.id]);
    await libraryService.handleSyncFiles({ libraryId: library.id, paths: [copy] });
    const rows = await sync();
    expect(rows).toHaveLength(2);
    expect(rows.filter((row) => row.checksum.equals(hash))).toHaveLength(1);
    await scan(rows.map((row) => row.id));
    const unchanged = await sync();
    expect(unchanged.find((row) => row.id === legacy.id)?.updateId).toBe(
      rows.find((row) => row.id === legacy.id)?.updateId,
    );
    await expect(media.getUploadAssetIdByChecksum(auth, hash.toString('base64'))).resolves.toMatchObject({
      status: 'duplicate',
    });
    await expect(
      media.getUploadAssetIdByChecksum(factory.auth({ user: { id: other.id } }), hash.toString('base64')),
    ).resolves.toBeUndefined();
    const temporaryUpload = path.join(root, 'incoming.jpg');
    mediaCtx.getMock(JobRepository).queue.mockResolvedValue();
    await expect(
      media.uploadAsset(
        auth,
        { fileCreatedAt: new Date(), fileModifiedAt: new Date(), assetData: bytes },
        mediumFactory.uploadFile({ checksum: hash, originalPath: temporaryUpload }),
      ),
    ).resolves.toMatchObject({ status: 'duplicate' });
    expect(mediaCtx.getMock(JobRepository).queue).toHaveBeenCalledWith({
      name: JobName.FileDelete,
      data: { files: [temporaryUpload, undefined] },
    });
    expect(await sync()).toHaveLength(2);

    const { result: managed } = await ctx.newAsset({ ownerId: user.id, checksum: hash });
    expect((await sync()).filter((row) => row.checksum.equals(hash)).map((row) => row.id)).toEqual([managed.id]);
    await ctx.get(AssetRepository).remove(managed);

    const beforeRootChange = new Map((await sync()).map((row) => [row.id, row.updateId]));
    await ctx.get(UserRepository).update(user.id, { uploadRoot: null });
    const afterRootChange = (await sync()).filter((row) => row.updateId !== beforeRootChange.get(row.id));
    expect(afterRootChange).toHaveLength(2);
    expect(afterRootChange.every((row) => !row.checksum.equals(hash))).toBe(true);
    await ctx.get(UserRepository).update(user.id, { uploadRoot: root });

    await rm(copy);
    await writeFile(first, 'different bytes after file replacement');
    await expect(media.getUploadAssetIdByChecksum(auth, hash.toString('base64'))).resolves.toBeUndefined();
    await scan(rows.map((row) => row.id));
    const refreshed = await sync();
    expect(refreshed.every((row) => !row.checksum.equals(hash))).toBe(true);
    const fresh = createHash('sha1').update('different bytes after file replacement').digest('base64');
    await expect(media.bulkUploadCheck(auth, { assets: [{ id: 'local', checksum: fresh }] })).resolves.toMatchObject({
      results: [{ assetId: legacy.id, reason: 'duplicate' }],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
