import path from 'node:path';
import { vitest } from 'vitest';
import { StorageCore } from 'src/cores/storage.core.js';
import { defaults } from 'src/dtos/config.dto.js';
import { AssetType, JobStatus } from 'src/enum.js';
import { StorageTemplateService } from 'src/services/storage-template.service.js';
import { AssetFactory } from 'test/factories/asset.factory.js';
import { UserFactory } from 'test/factories/user.factory.js';
import { getForStorageTemplate } from 'test/mappers.js';
import { ServiceMocks, makeStream, newTestService } from 'test/utils.js';

describe('Storage templates for account upload roots', () => {
  let sut: StorageTemplateService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    ({ sut, mocks } = newTestService(StorageTemplateService));

    mocks.systemMetadata.get.mockResolvedValue({ storageTemplate: { enabled: true } });

    sut.onConfigInit({ newConfig: defaults });
  });

  it.each(['single', 'bulk'])('applies the year/month template within the account upload root (%s)', async (mode) => {
    const uploadRoot = path.resolve('/external/photos');
    const user = UserFactory.create({ uploadRoot });
    const asset = AssetFactory.from({
      originalPath: path.join(uploadRoot, 'upload-id.jpg'),
      originalFileName: 'phone.jpg',
      fileCreatedAt: new Date('2026-11-15T12:00:00Z'),
    })
      .owner(user)
      .exif()
      .build();
    const config = structuredClone(defaults);
    config.storageTemplate.template = '{{y}}/{{MM}}/{{filename}}';
    sut.onConfigInit({ newConfig: config });
    const move = vitest.spyOn(sut['storageCore'], 'moveFile').mockResolvedValue();
    mocks.user.get.mockResolvedValue(user);
    mocks.user.getList.mockResolvedValue([user]);
    mocks.assetJob.getForStorageTemplateJob.mockResolvedValue(getForStorageTemplate(asset));
    mocks.assetJob.streamForStorageTemplateJob.mockReturnValue(makeStream([getForStorageTemplate(asset)]));

    if (mode === 'single') {
      await sut.handleMigrationSingle({ id: asset.id });
    } else {
      await sut.handleMigration();
    }
    expect(move).toHaveBeenCalledWith(
      expect.objectContaining({
        oldPath: asset.originalPath,
        newPath: path.join(uploadRoot, '2026', '11', 'phone.jpg'),
      }),
    );
  });

  it('adds +1 to a date filename occupied by a different upload inside the account root', async () => {
    const uploadRoot = path.resolve('/external/photos');
    const user = UserFactory.create({ uploadRoot });
    const time = new Date(2026, 10, 15, 12, 4, 5);
    const asset = AssetFactory.from({
      originalPath: path.join(uploadRoot, 'staged.jpg'),
      originalFileName: 'phone.jpg',
      fileCreatedAt: time,
    })
      .owner(user)
      .exif()
      .build();
    const config = structuredClone(defaults);
    config.storageTemplate.template = '{{y}}/{{MM}}/{{y}}-{{MM}}-{{dd}} {{HH}}.{{mm}}.{{ss}}';
    sut.onConfigInit({ newConfig: config });
    const stem = path.join(uploadRoot, '2026', '11', '2026-11-15 12.04.05');
    mocks.storage.checkFileExists.mockImplementation((file) => Promise.resolve(file === stem + '.jpg'));
    mocks.user.get.mockResolvedValue(user);
    mocks.assetJob.getForStorageTemplateJob.mockResolvedValue(getForStorageTemplate(asset));
    const move = vitest.spyOn(sut['storageCore'], 'moveFile').mockResolvedValue();
    await sut.handleMigrationSingle({ id: asset.id });
    expect(move).toHaveBeenCalledWith(expect.objectContaining({ newPath: stem + '+1.jpg' }));
  });

  it('leaves an upload already published under its capture date in place', async () => {
    const uploadRoot = path.resolve('/external/photos');
    const user = UserFactory.create({ uploadRoot });
    const asset = AssetFactory.from({
      originalPath: path.join(uploadRoot, '2026', '11', '2026-11-15 12.04.05+1.jpg'),
      fileCreatedAt: new Date(2026, 11, 6),
    })
      .owner(user)
      .exif()
      .build();
    mocks.systemMetadata.get.mockResolvedValue({
      storageTemplate: { enabled: true, template: '{{y}}/{{MM}}/{{y}}-{{MM}}-{{dd}} {{HH}}.{{mm}}.{{ss}}' },
    });
    mocks.user.get.mockResolvedValue(user);
    mocks.assetJob.getForStorageTemplateJob.mockResolvedValue(getForStorageTemplate(asset));
    const move = vitest.spyOn(sut['storageCore'], 'moveFile').mockResolvedValue();

    await expect(sut.handleMigrationSingle({ id: asset.id })).resolves.toBe(JobStatus.Success);
    expect(move).not.toHaveBeenCalled();
  });

  it('moves the motion video even when the still photo is already in its dated folder', async () => {
    const uploadRoot = path.resolve('/external/photos');
    const user = UserFactory.create({ uploadRoot });
    const video = AssetFactory.from({ type: AssetType.Video, originalPath: path.join(uploadRoot, 'staged.mp4') })
      .owner(user)
      .exif()
      .build();
    const still = AssetFactory.from({
      livePhotoVideoId: video.id,
      originalPath: path.join(uploadRoot, '2026', '11', '2026-11-15 12.04.05.jpg'),
    })
      .owner(user)
      .exif()
      .build();
    const config = structuredClone(defaults);
    config.storageTemplate.template = '{{y}}/{{MM}}/{{y}}-{{MM}}-{{dd}} {{HH}}.{{mm}}.{{ss}}';
    sut.onConfigInit({ newConfig: config });
    mocks.systemMetadata.get.mockResolvedValue({ storageTemplate: { ...config.storageTemplate, enabled: true } });
    mocks.user.get.mockResolvedValue(user);
    mocks.assetJob.getForStorageTemplateJob
      .mockResolvedValueOnce(getForStorageTemplate(still))
      .mockResolvedValueOnce(getForStorageTemplate(video));
    const move = vitest.spyOn(sut['storageCore'], 'moveFile').mockResolvedValue();

    await expect(sut.handleMigrationSingle({ id: still.id })).resolves.toBe(JobStatus.Success);
    expect(move).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ entityId: video.id }));
  });

  it('leaves scanned external-library assets inside the configured root in place', async () => {
    const uploadRoot = path.resolve('/external/photos');
    const user = UserFactory.create({ uploadRoot });
    const asset = AssetFactory.from({ originalPath: path.join(uploadRoot, 'existing.jpg'), isExternal: true })
      .owner(user)
      .exif()
      .build();
    mocks.user.get.mockResolvedValue(user);
    mocks.assetJob.getForStorageTemplateJob.mockResolvedValue(getForStorageTemplate(asset));
    const move = vitest.spyOn(sut['storageCore'], 'moveFile').mockResolvedValue();

    await sut.handleMigrationSingle({ id: asset.id });

    expect(move).not.toHaveBeenCalled();
  });

  it('should not move an asset whose original path is outside of the media location', async () => {
    const mediaLocation = path.resolve('/data');
    StorageCore.setMediaLocation(mediaLocation);

    const user = UserFactory.create({ uploadRoot: path.resolve('/external/photo') });
    const asset = AssetFactory.from({ originalPath: path.resolve('/external/photos/IMG_1.jpg') })
      .owner(user)
      .exif()
      .build();

    const moveFile = vitest.spyOn(sut['storageCore'], 'moveFile');

    mocks.user.get.mockResolvedValue(user);
    mocks.assetJob.getForStorageTemplateJob.mockResolvedValueOnce(getForStorageTemplate(asset));

    expect(await sut.handleMigrationSingle({ id: asset.id })).toBe(JobStatus.Success);

    expect(moveFile).not.toHaveBeenCalled();
    expect(mocks.asset.update).not.toHaveBeenCalled();
  });

  it('should keep managed assets in the managed library when an upload root is configured', async () => {
    const uploadRoot = path.resolve('/external/photos');
    const user = UserFactory.create({ uploadRoot });
    const asset = AssetFactory.from({ fileCreatedAt: new Date('2022-06-19T23:41:36.910Z') })
      .owner(user)
      .exif()
      .build();

    mocks.assetJob.streamForStorageTemplateJob.mockReturnValue(makeStream([getForStorageTemplate(asset)]));
    mocks.user.getList.mockResolvedValue([user]);
    const moveFile = vitest.spyOn(sut['storageCore'], 'moveFile').mockResolvedValue();

    await expect(sut.handleMigration()).resolves.toBe(JobStatus.Success);

    expect(moveFile).toHaveBeenCalledWith(
      expect.objectContaining({
        oldPath: asset.originalPath,
        newPath: path.join(
          StorageCore.getMediaLocation(),
          'library',
          user.id,
          '2022',
          '2022-06-19',
          asset.originalFileName,
        ),
      }),
    );
  });
});
