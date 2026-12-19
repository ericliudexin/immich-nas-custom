import { DateTime } from 'luxon';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isDatedUploadPath, publishDatedUpload } from 'src/services/shared/dated-upload.js';

describe('publishDatedUpload', () => {
  let workspace: string;
  let root: string;
  const date = DateTime.fromISO('2026-11-15T12:04:05+08:00', { setZone: true });

  beforeEach(async () => {
    workspace = await mkdtemp(path.join(tmpdir(), 'immich-dated-upload-'));
    root = path.join(workspace, 'photos');
    await mkdir(root);
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  async function stage(name: string, content: string) {
    const originalPath = path.join(workspace, name);
    await writeFile(originalPath, content);
    return {
      uuid: name,
      checksum: Buffer.alloc(20),
      originalPath,
      originalName: name,
      size: Buffer.byteLength(content),
    };
  }

  it('publishes the original and its sidecar under the capture year and month', async () => {
    const file = await stage('upload.JPG', 'photo');
    const sidecar = await stage('upload.xmp', 'tags');
    const result = await publishDatedUpload(root, date, file, sidecar);
    const original = path.join(root, '2026', '11', '2026-11-15 12.04.05.jpg');

    expect(result).toEqual({ originalPath: original, sidecarPath: original + '.xmp' });
    await expect(readFile(original, 'utf8')).resolves.toBe('photo');
    await expect(readFile(original + '.xmp', 'utf8')).resolves.toBe('tags');
    await expect(readdir(root)).resolves.toEqual(['2026']);
    expect(isDatedUploadPath(original, root)).toBe(true);
    expect(isDatedUploadPath(path.join(root, 'upload.JPG'), root)).toBe(false);
  });

  it('does not overwrite a different upload from the same second', async () => {
    const files = await Promise.all([stage('one.jpg', 'one'), stage('two.jpg', 'two')]);
    const results = await Promise.all(files.map((file) => publishDatedUpload(root, date, file)));
    const paths = results.map(({ originalPath }) => originalPath);

    expect(paths.map((file) => path.basename(file)).sort()).toEqual([
      '2026-11-15 12.04.05+1.jpg',
      '2026-11-15 12.04.05.jpg',
    ]);
    expect(paths.every((file) => isDatedUploadPath(file, root))).toBe(true);
    expect(await Promise.all(paths.map((file) => readFile(file, 'utf8')))).toEqual(['one', 'two']);
  });
});
