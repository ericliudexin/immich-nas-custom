import { createReadStream, existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { ConfigRepository } from 'src/repositories/config.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { MapRepository } from 'src/repositories/map.repository.js';
import { SystemMetadataRepository } from 'src/repositories/system-metadata.repository.js';

vi.mock('node:fs', { spy: true });
vi.mock('node:fs/promises', { spy: true });

const mockCityNames = (names?: Record<string, string>) => {
  if (names) {
    vi.mocked(readFile).mockResolvedValue(JSON.stringify(names));
  } else {
    vi.mocked(readFile).mockRejectedValue(Object.assign(new Error('File not found'), { code: 'ENOENT' }));
  }
};

describe(MapRepository.name, () => {
  const place = { id: 1_921_735, countryCode: 'CN', name: 'Aodong', admin1Name: 'Fujian' };
  const point = { latitude: 25.4, longitude: 119.7 };
  let sut: MapRepository;

  beforeEach(() => {
    const query = {
      selectFrom: vi.fn().mockReturnThis(),
      selectAll: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      orderBy: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      executeTakeFirst: vi.fn().mockResolvedValue(place),
    };
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(createReadStream).mockReturnValue(
      Readable.from(['CN\tCHN\t156\tCH\tChina\n']) as ReturnType<typeof createReadStream>,
    );
    const logger = { setContext: vi.fn(), debug: vi.fn(), verboseFn: vi.fn(), log: vi.fn(), warn: vi.fn() };
    sut = new MapRepository(
      new ConfigRepository(),
      {} as SystemMetadataRepository,
      logger as unknown as LoggingRepository,
      query as unknown as ConstructorParameters<typeof MapRepository>[3],
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses the Chinese name for the matched GeoNames ID', async () => {
    mockCityNames({ 1_921_735: '敖东镇', 1_921_736: '同名的另一个地点' });

    await expect(sut.reverseGeocode(point)).resolves.toEqual({ country: 'China', state: 'Fujian', city: '敖东镇' });
  });

  it('uses the original name if the matched GeoNames ID has no translation', async () => {
    mockCityNames({ 1_921_736: '同名的另一个地点' });

    await expect(sut.reverseGeocode(point)).resolves.toMatchObject({ city: 'Aodong' });
  });

  it('uses the original name when the optional city names file does not exist', async () => {
    mockCityNames();

    await expect(sut.reverseGeocode(point)).resolves.toMatchObject({ city: 'Aodong' });
  });
});
