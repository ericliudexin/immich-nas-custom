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
  const place = { id: 1_921_735, countryCode: 'CN', name: 'Aodong', admin1Name: 'Fujian', admin1Code: '07' };
  const executeTakeFirst = vi.fn();
  const point = { latitude: 25.4, longitude: 119.7 };
  let sut: MapRepository;

  beforeEach(() => {
    executeTakeFirst.mockReset().mockResolvedValue(place);
    const query = {
      selectFrom: vi.fn().mockReturnThis(),
      selectAll: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      orderBy: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      executeTakeFirst,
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

  it('groups a township and the prefecture seat into the same city even with separate translations', async () => {
    mockCityNames({ 1_921_735: '敖东镇', 1_810_821: '福州' });
    executeTakeFirst
      .mockResolvedValueOnce({ ...place, admin2Code: '3501' })
      .mockResolvedValueOnce({ ...place, id: 1_810_821, name: 'Fuzhou', admin2Code: '3501' });

    const expected = { country: 'China', state: 'Fujian', city: '福州市' };
    await expect(sut.reverseGeocode(point)).resolves.toEqual(expected);
    await expect(sut.reverseGeocode({ latitude: 26.08, longitude: 119.3 })).resolves.toEqual(expected);
  });

  it.each([
    ['02', '3301', '杭州市'],
    ['02', '3304', '嘉兴市'],
    ['22', null, '北京市'],
    ['23', '12324204', '上海市'],
    ['28', '', '天津市'],
    ['33', '8739734', '重庆市'],
    ['29', '5329', '大理白族自治州'],
    ['31', '1797544', '琼海市'],
  ])('resolves CN.%s.%s as %s without a translation file', async (admin1Code, admin2Code, city) => {
    mockCityNames();
    executeTakeFirst.mockResolvedValueOnce({ ...place, admin1Code, admin2Code });

    await expect(sut.reverseGeocode(point)).resolves.toMatchObject({ city });
  });

  it.each([
    [1_790_645, '07', '', '厦门市'],
    [13_308_730, '', '', '深圳市'],
    [6_642_286, '12', '4211', '鄂州市'],
  ])(
    'corrects missing or incorrect administrative codes for GeoNames ID %i',
    async (id, admin1Code, admin2Code, city) => {
      executeTakeFirst.mockResolvedValueOnce({ ...place, id, admin1Code, admin2Code });

      await expect(sut.reverseGeocode(point)).resolves.toMatchObject({ city });
    },
  );

  it('preserves Macau names when GeoNames incorrectly assigns them to Zhuhai', async () => {
    mockCityNames({ 13_527_316: '望德堂区' });
    executeTakeFirst.mockResolvedValueOnce({ ...place, id: 13_527_316, admin1Code: '30', admin2Code: '4404' });

    await expect(sut.reverseGeocode(point)).resolves.toMatchObject({ city: '望德堂区' });
  });

  it('keeps the existing local name outside mainland China even for matching administrative codes', async () => {
    mockCityNames({ 1_735_161: '吉隆坡' });
    executeTakeFirst.mockResolvedValueOnce({
      id: 1_735_161,
      countryCode: 'MY',
      name: 'Kuala Lumpur',
      admin1Code: '07',
      admin2Code: '3501',
    });

    await expect(sut.reverseGeocode(point)).resolves.toMatchObject({ city: '吉隆坡' });
  });

  it.each([null, '', '9999', '3301'])(
    'falls back to the local name for missing or inconsistent code %s',
    async (admin2Code) => {
      executeTakeFirst.mockResolvedValueOnce({ ...place, admin2Code });
      mockCityNames({ 1_921_735: '敖东镇', 1_921_736: '同名的另一个地点' });

      await expect(sut.reverseGeocode(point)).resolves.toEqual({ country: 'China', state: 'Fujian', city: '敖东镇' });
    },
  );

  it('uses the original name if the matched GeoNames ID has no translation', async () => {
    mockCityNames({ 1_921_736: '同名的另一个地点' });

    await expect(sut.reverseGeocode(point)).resolves.toMatchObject({ city: 'Aodong' });
  });

  it('uses the original name when the optional city names file does not exist', async () => {
    mockCityNames();

    await expect(sut.reverseGeocode(point)).resolves.toMatchObject({ city: 'Aodong' });
  });
});
