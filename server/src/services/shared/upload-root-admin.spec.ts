import { BadRequestException } from '@nestjs/common';
import type { Stats } from 'node:fs';
import path from 'node:path';
import { StorageCore } from 'src/cores/storage.core.js';
import { JobName } from 'src/enum.js';
import { UserAdminService } from 'src/services/user-admin.service.js';
import { authStub } from 'test/fixtures/auth.stub.js';
import { userStub } from 'test/fixtures/user.stub.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

describe('Account upload and machine learning settings', () => {
  let sut: UserAdminService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    ({ sut, mocks } = newTestService(UserAdminService));

    mocks.user.get.mockImplementation((userId) =>
      Promise.resolve([userStub.admin, userStub.user1].find((user) => user.id === userId) ?? undefined),
    );
  });

  it('should not create a user with an upload root that does not exist', async () => {
    const mediaLocation = path.resolve('/data');
    StorageCore.setMediaLocation(mediaLocation);

    const uploadRoot = path.resolve('/external/photos');
    mocks.storage.stat.mockRejectedValue({ code: 'ENOENT' });
    mocks.user.getAdmin.mockResolvedValue(userStub.admin);

    await expect(
      sut.create({
        email: 'john_smith@email.com',
        name: 'John Smith',
        password: 'password',
        uploadRoot,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(mocks.user.create).not.toHaveBeenCalled();
  });

  it('should save other settings when an unchanged upload root is unavailable', async () => {
    const uploadRoot = path.resolve('/external/photos');
    const user = { ...userStub.user1, uploadRoot };
    mocks.user.get.mockResolvedValue(user);
    mocks.storage.stat.mockRejectedValue(Object.assign(new Error('Missing directory'), { code: 'ENOENT' }));
    mocks.user.update.mockResolvedValue({ ...user, name: 'Updated name' });

    await expect(sut.update(authStub.admin, user.id, { uploadRoot, name: 'Updated name' })).resolves.toMatchObject({
      uploadRoot,
      name: 'Updated name',
    });

    expect(mocks.storage.stat).not.toHaveBeenCalled();
    expect(mocks.storage.checkFileExists).not.toHaveBeenCalled();
    expect(mocks.user.update).toHaveBeenCalledWith(user.id, { name: 'Updated name', updatedAt: expect.any(Date) });
  });

  it.each(['', null])('should clear the upload root without checking the old directory (%j)', async (uploadRoot) => {
    const user = { ...userStub.user1, uploadRoot: path.resolve('/external/photos') };
    mocks.user.get.mockResolvedValue(user);
    mocks.user.update.mockResolvedValue({ ...user, uploadRoot: null });

    await expect(sut.update(authStub.admin, user.id, { uploadRoot })).resolves.toMatchObject({ uploadRoot: null });

    expect(mocks.storage.stat).not.toHaveBeenCalled();
    expect(mocks.storage.checkFileExists).not.toHaveBeenCalled();
    expect(mocks.user.update).toHaveBeenCalledWith(user.id, { uploadRoot: null, updatedAt: expect.any(Date) });
  });

  it('should validate and save a changed upload root', async () => {
    const user = { ...userStub.user1, uploadRoot: path.resolve('/external/photos') };
    const uploadRoot = path.resolve('/external/new-photos');
    mocks.user.get.mockResolvedValue(user);
    mocks.storage.stat.mockResolvedValue({ isDirectory: () => true } as Stats);
    mocks.storage.checkFileExists.mockResolvedValue(true);
    mocks.user.update.mockResolvedValue({ ...user, uploadRoot });

    await expect(sut.update(authStub.admin, user.id, { uploadRoot })).resolves.toMatchObject({ uploadRoot });

    expect(mocks.storage.stat).toHaveBeenCalledWith(uploadRoot);
    expect(mocks.storage.checkFileExists).toHaveBeenCalledWith(uploadRoot, expect.any(Number));
    expect(mocks.user.update).toHaveBeenCalledWith(user.id, { uploadRoot, updatedAt: expect.any(Date) });
  });

  it('should clear only this account’s machine learning results when exclusion is enabled', async () => {
    const user = { ...userStub.user1, excludeFromMl: true };
    const thumbnailPath = '/data/thumbs/person.jpg';
    mocks.mlPolicy.updateAndClearMlResults.mockResolvedValue({ user, thumbnails: [thumbnailPath] });

    await expect(sut.update(authStub.admin, user.id, { excludeFromMl: true })).resolves.toMatchObject({
      excludeFromMl: true,
    });

    expect(mocks.mlPolicy.updateAndClearMlResults).toHaveBeenCalledWith(user.id, {
      excludeFromMl: true,
      updatedAt: expect.any(Date),
    });
    expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.FileDelete, data: { files: [thumbnailPath] } });
  });

  it('should reject an upload root that does not exist', async () => {
    const mediaLocation = path.resolve('/data');
    StorageCore.setMediaLocation(mediaLocation);

    const uploadRoot = path.resolve('/external/photos');
    mocks.storage.stat.mockRejectedValue({ code: 'ENOENT' });
    mocks.user.update.mockResolvedValue(userStub.user1);

    const updating = sut.update(authStub.admin, userStub.user1.id, { uploadRoot });

    await expect(updating).rejects.toBeInstanceOf(BadRequestException);
    await expect(updating).rejects.toThrowError('Invalid upload root: Path does not exist');
    expect(mocks.user.update).not.toHaveBeenCalled();
  });

  it('should reject an upload root inside the media location', async () => {
    const mediaLocation = path.resolve('/data');
    StorageCore.setMediaLocation(mediaLocation);

    const uploadRoot = path.join(mediaLocation, 'library', 'photos');
    mocks.user.update.mockResolvedValue(userStub.user1);

    const updating = sut.update(authStub.admin, userStub.user1.id, { uploadRoot });

    await expect(updating).rejects.toBeInstanceOf(BadRequestException);
    await expect(updating).rejects.toThrowError('Invalid upload root: Path must be outside the Immich media location');
    expect(mocks.user.update).not.toHaveBeenCalled();
  });
});
