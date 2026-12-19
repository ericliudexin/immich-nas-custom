import type { Stats } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { AssetMediaStatus } from 'src/dtos/asset-media-response.dto.js';
import { AssetMediaCreateDto, UploadFieldName } from 'src/dtos/asset-media.dto.js';
import { JobName } from 'src/enum.js';
import { AssetMediaService } from 'src/services/asset-media.service.js';
import { AssetFactory } from 'test/factories/asset.factory.js';
import { authStub } from 'test/fixtures/auth.stub.js';
import { userStub } from 'test/fixtures/user.stub.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

function uploadRequest(fieldName: UploadFieldName, originalName: string) {
  return {
    auth: authStub.admin,
    fieldName,
    body: {},
    file: { uuid: 'uuid', checksum: Buffer.alloc(20), originalPath: originalName, originalName, size: 5 },
  };
}

describe('Account upload paths', () => {
  let sut: AssetMediaService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    ({ sut, mocks } = newTestService(AssetMediaService));
  });

  it('should use the configured upload directory directly for originals and sidecars', async () => {
    const uploadRoot = resolve('/external/photos');
    mocks.user.get.mockResolvedValue({ ...userStub.admin, uploadRoot });
    mocks.storage.stat.mockResolvedValue({ isDirectory: () => true } as Stats);
    mocks.storage.checkFileExists.mockResolvedValue(true);

    for (const [fieldName, filename] of [
      [UploadFieldName.ASSET_DATA, 'image.jpg'],
      [UploadFieldName.SIDECAR_DATA, 'image.xmp'],
    ] as const) {
      expect(await sut.getUploadFolder(uploadRequest(fieldName, filename))).toBe(uploadRoot);
    }

    expect(mocks.storage.mkdirSync).not.toHaveBeenCalled();
  });

  it('should reject a missing configured directory instead of creating it or using default storage', async () => {
    const uploadRoot = resolve('/external/missing');
    mocks.user.get.mockResolvedValue({ ...userStub.admin, uploadRoot });
    mocks.storage.stat.mockRejectedValue(Object.assign(new Error('Missing directory'), { code: 'ENOENT' }));

    await expect(sut.getUploadFolder(uploadRequest(UploadFieldName.ASSET_DATA, 'image.jpg'))).rejects.toThrow(
      'Upload directory is unavailable',
    );
    expect(mocks.storage.mkdirSync).not.toHaveBeenCalled();
  });

  describe('Dated uploads', () => {
    let work: string;
    let uploadRoot: string;
    let staged: string;
    let published: string;
    const dto = {
      fileCreatedAt: new Date('2022-06-19T23:41:36.910Z'),
      fileModifiedAt: new Date('2022-06-19T23:41:36.910Z'),
      isFavorite: false,
    } as AssetMediaCreateDto;

    beforeEach(async () => {
      work = await mkdtemp(join(tmpdir(), 'immich-upload-service-'));
      uploadRoot = join(work, 'photos');
      staged = join(work, 'uuid.jpg');
      published = join(uploadRoot, '2026', '11', '2026-11-15 12.04.05.jpg');
      await mkdir(uploadRoot);
      await writeFile(staged, 'photo');
      mocks.systemMetadata.get.mockResolvedValue({
        storageTemplate: { enabled: true, template: '{{y}}/{{MM}}/{{y}}-{{MM}}-{{dd}} {{HH}}.{{mm}}.{{ss}}' },
      });
      mocks.user.get.mockResolvedValue({ ...userStub.admin, uploadRoot });
      mocks.metadata.readTags.mockResolvedValue({ DateTimeOriginal: '2026:11:15 12:04:05' });
      mocks.database.withLock.mockImplementation((_lock, run) => run());
    });

    afterEach(async () => {
      await rm(work, { recursive: true, force: true });
    });

    it('records a completed dated upload at its final path before queuing metadata extraction', async () => {
      const file = {
        uuid: 'uuid',
        originalPath: staged,
        checksum: Buffer.alloc(20),
        originalName: 'phone.jpg',
        size: 5,
      };
      const asset = AssetFactory.create({ originalPath: published });
      mocks.asset.create.mockImplementation(async (input) => {
        expect(input.originalPath).toBe(published);
        await expect(readFile(input.originalPath, 'utf8')).resolves.toBe('photo');
        return asset;
      });

      await expect(sut.uploadAsset(authStub.admin, dto, file)).resolves.toEqual({
        id: asset.id,
        status: AssetMediaStatus.CREATED,
      });
      await expect(readdir(uploadRoot)).resolves.toEqual(['2026']);
      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.AssetExtractMetadata,
        data: { id: asset.id, source: 'upload' },
      });
      expect(mocks.storage.unlink).toHaveBeenCalledExactlyOnceWith(staged);
    });

    it('queues both staged and published files when asset creation fails', async () => {
      const file = {
        uuid: 'uuid',
        originalPath: staged,
        checksum: Buffer.alloc(20),
        originalName: 'phone.jpg',
        size: 5,
      };
      const sidecar = {
        ...file,
        uuid: 'tags',
        originalPath: join(work, 'tags.xmp'),
        originalName: 'tags.xmp',
        size: 4,
      };
      await writeFile(sidecar.originalPath, 'tags');
      mocks.asset.create.mockRejectedValue(new Error('Insert failed'));

      await expect(sut.uploadAsset(authStub.admin, dto, file, sidecar)).rejects.toThrow('Insert failed');
      expect(mocks.job.queue).toHaveBeenCalledExactlyOnceWith({
        name: JobName.FileDelete,
        data: { files: [staged, sidecar.originalPath, published, published + '.xmp'] },
      });
    });
  });
});
