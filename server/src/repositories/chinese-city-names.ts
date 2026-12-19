import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import type { ConfigRepository } from 'src/repositories/config.repository.js';
import type { LoggingRepository } from 'src/repositories/logging.repository.js';

const cityNamesSchema = z.record(z.string().regex(/^[1-9]\d*$/), z.string().trim().min(1).max(200));

export async function readChineseCityNames(config: ConfigRepository, logger: LoggingRepository) {
  const { geodata } = config.getEnv().resourcePaths;
  const filePath = join(dirname(geodata.cities500), 'city-names.zh-Hans.json');
  try {
    const names = cityNamesSchema.parse(JSON.parse(await readFile(filePath, 'utf8')));
    return new Map(Object.entries(names).map(([id, name]) => [Number(id), name]));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn(`Could not load Chinese city names from ${filePath}`);
    }
    return new Map<number, string>();
  }
}
