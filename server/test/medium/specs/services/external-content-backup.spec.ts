import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { vi } from 'vitest';
import { StorageCore } from 'src/cores/storage.core.js';
import { TransactionHandle } from 'src/database.js';
import { defaults } from 'src/dtos/config.dto.js';
import { ChecksumAlgorithm, JobName } from 'src/enum.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AssetJobRepository } from 'src/repositories/asset-job.repository.js';
import { AssetUploadRepository } from 'src/repositories/asset-upload.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { JobRepository } from 'src/repositories/job.repository.js';
import { LibraryRepository } from 'src/repositories/library.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { MetadataRepository } from 'src/repositories/metadata.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { SyncRepository } from 'src/repositories/sync.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { AssetMediaService } from 'src/services/asset-media.service.js';
import { AssetUploadService } from 'src/services/asset-upload.service.js';
import { LibraryService } from 'src/services/library.service.js';
import { mediumFactory, newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

StorageCore.setMediaLocation('/photos');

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
    ctx.getMock(JobRepository).queue.mockResolvedValue();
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
    const scan = () => libraryService.handleQueueSyncFiles({ id: library.id });
    const sync = async () => {
      await using trx = new TransactionHandle(
        await database.startTransaction().setIsolationLevel('repeatable read').execute(),
      );
      return await Array.fromAsync(
        ctx
          .get(SyncRepository)
          .asset.getUpserts({ trx, userId: user.id, nowId: 'ffffffff-ffff-ffff-ffff-ffffffffffff' }),
      );
    };
    await scan();
    await libraryService.handleSyncFiles({ libraryId: library.id, paths: [copy] });
    const rows = await sync();
    expect(rows).toHaveLength(2);
    expect(rows.filter((row) => row.checksum.equals(hash))).toHaveLength(1);
    await scan();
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
    const { sut: resumed, ctx: resumedCtx } = newMediumService(AssetUploadService, {
      database,
      real: [AssetRepository, AssetUploadRepository, StorageRepository],
      mock: [LoggingRepository],
    });
    const resumePath = path.join(root, 'resume.jpg');
    await writeFile(resumePath, bytes);
    const { upload } = await resumedCtx.newUpload({
      ownerId: user.id,
      path: resumePath,
      size: bytes.length,
      checksum: hash,
    });
    const duplicate = await resumed.onComplete(auth, upload.id, resumePath, hash, hash, new Date());
    expect(duplicate.status).toBe('duplicate');
    expect(rows.map((row) => row.id)).toContain(duplicate.id);
    await expect(readFile(resumePath)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(first)).toEqual(bytes);
    expect(await resumedCtx.get(AssetUploadRepository).getPendingFile(upload.id, user.id)).toBeUndefined();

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

    const { result: reserved } = await ctx.newAsset({
      ownerId: user.id,
      libraryId: library.id,
      originalPath: path.join(root, 'live-photo.mov'),
      isExternal: true,
      checksum: hash,
      checksumAlgorithm: ChecksumAlgorithm.sha1File,
    });
    const withLivePhoto = await sync();
    expect(withLivePhoto.filter((row) => row.checksum.equals(hash)).map((row) => row.id)).toEqual([reserved.id]);
    expect(new Set(withLivePhoto.map((row) => row.checksum.toString('hex'))).size).toBe(3);
    await ctx.get(AssetRepository).remove(reserved);

    const beforeRootChange = new Map((await sync()).map((row) => [row.id, row.updateId]));
    await ctx.get(UserRepository).update(user.id, { uploadRoot: null });
    const afterRootChange = (await sync()).filter((row) => row.updateId !== beforeRootChange.get(row.id));
    expect(afterRootChange).toHaveLength(2);
    expect(afterRootChange.every((row) => !row.checksum.equals(hash))).toBe(true);
    await ctx.get(UserRepository).update(user.id, { uploadRoot: root });

    await rm(copy);
    await writeFile(first, 'different bytes after file replacement');
    await expect(media.getUploadAssetIdByChecksum(auth, hash.toString('base64'))).resolves.toBeUndefined();
    await scan();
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

it.each([false, true])('publishes the completed upload and sidecar once (date template %s)', async (dated) => {
  const database = await getKyselyDB();
  const work = await mkdtemp(path.join(tmpdir(), 'immich-resume-'));
  const root = path.join(work, 'photos');
  await mkdir(root);
  try {
    const { sut, ctx } = newMediumService(AssetUploadService, {
      database,
      real: [
        AssetRepository,
        AssetUploadRepository,
        StorageRepository,
        UserRepository,
        DatabaseRepository,
        MetadataRepository,
      ],
      mock: [JobRepository, EventRepository, LoggingRepository],
    });
    ctx.getMock(JobRepository).queue.mockResolvedValue();
    ctx.getMock(EventRepository).emit.mockResolvedValue();
    const config = structuredClone(defaults);
    if (dated) {
      config.storageTemplate.enabled = true;
      config.storageTemplate.template = '{{y}}/{{MM}}/{{y}}-{{MM}}-{{dd}} {{HH}}.{{mm}}.{{ss}}';
      vi.spyOn(ctx.get(MetadataRepository), 'readTags').mockResolvedValue({ DateTimeOriginal: '2026:11:15 12:04:05' });
    }
    vi.spyOn(sut, 'getConfig').mockResolvedValue(config);
    const { user } = await ctx.newUser({ uploadRoot: root });
    const auth = factory.auth({ user: { id: user.id } });
    const staged = path.join(work, 'photo.jpg');
    const sidecarPath = staged + '.xmp';
    const bytes = Buffer.from('resumable file');
    const checksum = createHash('sha1').update(bytes).digest();
    await writeFile(staged, bytes);
    await writeFile(sidecarPath, 'tags');
    const { upload } = await ctx.newUpload({
      ownerId: user.id,
      path: staged,
      checksum,
      size: bytes.length,
      sidecarPath,
    });
    const result = await sut.onComplete(auth, upload.id, staged, checksum, checksum, new Date());
    expect(result).toEqual({ id: upload.id, status: 'created' });
    const originalPath = dated
      ? path.join(root, '2026', '11', '2026-11-15 12.04.05.jpg')
      : path.join(root, 'photo.jpg');
    const asset = await database
      .selectFrom('asset')
      .select('originalPath')
      .where('id', '=', upload.id)
      .executeTakeFirstOrThrow();
    expect(asset.originalPath).toBe(originalPath);
    const xmp = await database
      .selectFrom('asset_file')
      .select('path')
      .where('assetId', '=', upload.id)
      .executeTakeFirstOrThrow();
    expect(xmp.path).toBe(originalPath + '.xmp');
    expect(await readFile(originalPath)).toEqual(bytes);
    expect(await readFile(xmp.path, 'utf8')).toBe('tags');
    await expect(readFile(staged)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(sidecarPath)).rejects.toMatchObject({ code: 'ENOENT' });
    const library = await ctx
      .get(LibraryRepository)
      .create({ ownerId: user.id, name: 'photos', importPaths: [root], exclusionPatterns: [] });
    await expect(ctx.get(AssetRepository).filterNewExternalAssetPaths(library.id, [originalPath])).resolves.toEqual([]);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});
