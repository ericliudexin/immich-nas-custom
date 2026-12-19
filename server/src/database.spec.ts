import { columns } from 'src/database.js';

describe('mobile asset sync', () => {
  it.each(['syncAsset', 'syncAlbumAsset', 'syncPartnerAsset'] as const)(
    '%s uses the stored asset checksum so external copies keep separate identities',
    (projection) => {
      expect(columns[projection]).toContain('asset.checksum');
    },
  );
});
