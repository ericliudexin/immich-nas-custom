import { BadRequestException } from '@nestjs/common';
import { defaults } from 'src/dtos/config.dto.js';
import { CronJob, ImmichWorker, JobName } from 'src/enum.js';
import { QueueService } from 'src/services/queue.service.js';
import { SmartAlbumService } from 'src/services/smart-album.service.js';
import { AssetFactory } from 'test/factories/asset.factory.js';
import { newUuid } from 'test/small.factory.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

const makeRule = (overrides: Record<string, unknown> = {}) =>
  ({
    albumId: newUuid(),
    startDate: null,
    endDate: null,
    ownerIds: [],
    ...overrides,
  }) as any;

it('schedules smart album sync only on the worker holding the nightly jobs lock', async () => {
  const { sut, mocks } = newTestService(QueueService);
  mocks.config.getWorker.mockReturnValue(ImmichWorker.Api);
  mocks.database.tryLock.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  mocks.cron.create.mockReturnValue(undefined);
  mocks.job.queue.mockResolvedValue();

  await sut.onConfigInit({ newConfig: defaults });
  expect(mocks.cron.create).not.toHaveBeenCalled();

  await sut.onConfigInit({ newConfig: defaults });
  const schedules = mocks.cron.create.mock.calls.filter(([job]) => job.name === CronJob.SmartAlbumSync);
  expect(schedules).toHaveLength(1);
  const [[schedule]] = schedules;
  expect(schedule).toMatchObject({ expression: '*/10 * * * *', start: true });
  schedule.onTick();
  expect(mocks.job.queue).toHaveBeenCalledExactlyOnceWith({ name: JobName.SmartAlbumSyncAll });
});

describe(SmartAlbumService.name, () => {
  let sut: SmartAlbumService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    ({ sut, mocks } = newTestService(SmartAlbumService));
  });

  it('should work', () => {
    expect(sut).toBeDefined();
  });

  describe('handleSyncAll', () => {
    it('should queue a sync job for each rule', async () => {
      mocks.smartAlbum.getSmartAlbumRules.mockResolvedValue([makeRule({ albumId: 'a1' }), makeRule({ albumId: 'a2' })]);

      await sut.handleSyncAll();

      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        { name: JobName.SmartAlbumSync, data: { id: 'a1' } },
        { name: JobName.SmartAlbumSync, data: { id: 'a2' } },
      ]);
    });
  });

  describe('sync', () => {
    it('should notify members after a successful reconciliation', async () => {
      const albumId = newUuid();
      const userId = newUuid();
      mocks.smartAlbum.reconcileSmartAlbum.mockResolvedValue(true);
      mocks.album.getById.mockResolvedValue({ id: albumId, albumUsers: [{ user: { id: userId } }] } as any);

      await sut.sync(albumId);

      expect(mocks.smartAlbum.reconcileSmartAlbum).toHaveBeenCalledWith(albumId);
      expect(mocks.event.emit).toHaveBeenCalledWith('AlbumUpdate', {
        id: albumId,
        userIds: [userId],
        recipientIds: [userId],
      });
    });

    it('should skip notifications when reconciled membership is unchanged', async () => {
      mocks.smartAlbum.reconcileSmartAlbum.mockResolvedValue(false);

      await sut.sync(newUuid());

      expect(mocks.album.getById).not.toHaveBeenCalled();
      expect(mocks.event.emit).not.toHaveBeenCalled();
    });
  });

  describe('onAssetCreate', () => {
    it('should return immediately even if the background enqueue later fails', async () => {
      const { id, ownerId } = AssetFactory.create();
      const pending = Promise.withResolvers<void>();
      mocks.smartAlbum.getSmartAlbumRules.mockResolvedValue([]);
      mocks.job.queue.mockReturnValue(pending.promise);

      expect(sut.onAssetCreate({ asset: { id, ownerId } })).toBeUndefined();
      expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.SmartAlbumSync, data: { assetId: id } });
      expect(mocks.smartAlbum.getSmartAlbumRules).not.toHaveBeenCalled();
      expect(mocks.album.addAssetIds).not.toHaveBeenCalled();

      pending.reject(new Error('Queue unavailable'));
      await pending.promise.catch(() => {});
      expect(mocks.logger.error).toHaveBeenCalledWith(expect.stringContaining('Queue unavailable'), expect.any(String));
    });
  });

  describe('asset sync job', () => {
    it('should add a new asset that matches a rule', async () => {
      const asset = AssetFactory.create({ fileCreatedAt: new Date('2024-05-15T00:00:00.000Z') });
      mocks.smartAlbum.getSmartAlbumRules.mockResolvedValue([
        makeRule({
          albumId: 'album-1',
          startDate: new Date('2024-05-01T00:00:00.000Z'),
          endDate: new Date('2024-05-31T00:00:00.000Z'),
          ownerIds: [asset.ownerId],
        }),
      ]);
      mocks.asset.getByIds.mockResolvedValue([asset] as any);

      await sut.handleSync({ assetId: asset.id });

      expect(mocks.album.addAssetIds).toHaveBeenCalledWith('album-1', [asset.id]);
    });

    it('should ignore a new asset whose owner is not selected', async () => {
      const asset = AssetFactory.create();
      mocks.smartAlbum.getSmartAlbumRules.mockResolvedValue([makeRule({ albumId: 'album-1', ownerIds: [newUuid()] })]);
      mocks.asset.getByIds.mockResolvedValue([asset] as any);

      await sut.handleSync({ assetId: asset.id });

      expect(mocks.album.addAssetIds).not.toHaveBeenCalled();
    });

    it('should ignore a new asset outside the configured range', async () => {
      const asset = AssetFactory.create({ fileCreatedAt: new Date('2024-06-15T00:00:00.000Z') });
      mocks.smartAlbum.getSmartAlbumRules.mockResolvedValue([
        makeRule({
          albumId: 'album-1',
          startDate: new Date('2024-05-01T00:00:00.000Z'),
          endDate: new Date('2024-05-31T00:00:00.000Z'),
          ownerIds: [asset.ownerId],
        }),
      ]);
      mocks.asset.getByIds.mockResolvedValue([asset] as any);

      await sut.handleSync({ assetId: asset.id });

      expect(mocks.album.addAssetIds).not.toHaveBeenCalled();
    });
  });

  describe('upsertRule', () => {
    it('should return the committed rule even when the background enqueue fails', async () => {
      const saved = makeRule();
      const pending = Promise.withResolvers<void>();
      mocks.smartAlbum.upsertSmartAlbumRule.mockResolvedValue(saved);
      mocks.smartAlbum.getSmartAlbumRule.mockResolvedValue(undefined);
      mocks.job.queue.mockReturnValue(pending.promise);

      await expect(sut.upsertRule(saved.albumId, {})).resolves.toEqual(saved);
      expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.SmartAlbumSync, data: { id: saved.albumId } });
      expect(mocks.smartAlbum.getSmartAlbumRule).not.toHaveBeenCalled();

      pending.reject(new Error('Queue unavailable'));
      await pending.promise.catch(() => {});
      expect(mocks.logger.error).toHaveBeenCalled();
    });

    it('should deduplicate the selected owners before saving', async () => {
      const albumId = newUuid();

      mocks.smartAlbum.upsertSmartAlbumRule.mockResolvedValue(makeRule({ albumId }));
      mocks.job.queue.mockResolvedValue();

      await sut.upsertRule(albumId, { ownerIds: ['u1', 'u2', 'u1'] });

      expect(mocks.smartAlbum.upsertSmartAlbumRule).toHaveBeenCalledWith({
        albumId,
        startDate: null,
        endDate: null,
        ownerIds: ['u1', 'u2'],
      });
      expect(mocks.smartAlbum.reconcileSmartAlbum).not.toHaveBeenCalled();
    });

    it('should reject an unknown album', async () => {
      mocks.smartAlbum.upsertSmartAlbumRule.mockResolvedValue(undefined);

      await expect(sut.upsertRule(newUuid(), {})).rejects.toBeInstanceOf(BadRequestException);
      expect(mocks.job.queue).not.toHaveBeenCalled();
    });
  });
});
