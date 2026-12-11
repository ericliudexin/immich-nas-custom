import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('uses untagged Han names for Chinese places while preserving tagged names', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'immich-city-names-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const cities = join(directory, 'cities.txt');
  const aliases = join(directory, 'aliases.txt');
  const output = join(directory, 'names.json');
  const city = (id, country) => [id, 'Place', '', '', '0', '0', 'P', 'PPL', country].join('\t');

  await writeFile(cities, [city(1, 'CN'), city(2, 'CN'), city(3, 'JP'), city(4, 'CN'), city(5, 'MY')].join('\n'));
  await writeFile(
    aliases,
    [
      '1\t1\t\t昌洒\t\t\t\t',
      '2\t2\t\t地名\t1\t\t\t',
      '3\t2\tzh-Hans\t正名\t\t\t\t',
      '4\t3\t\t日本の地名\t\t\t\t',
      '5\t3\t\t漢字\t\t\t\t',
      '6\t4\t\tOld 地名\t\t\t\t',
      '7\t4\t\t旧名\t\t\t\t1',
      '8\t1\tzh-Hant\t昌灑\t1\t\t\t',
      '9\t5\tzh-Hant\t峇六拜\t\t\t\t',
    ].join('\n'),
  );

  const generator = fileURLToPath(new URL('./build-city-names-zh-hans.mjs', import.meta.url));
  execFileSync(process.execPath, [generator, cities, output, aliases]);
  assert.deepEqual(JSON.parse(await readFile(output, 'utf8')), { 1: '昌洒', 2: '正名', 5: '峇六拜' });
});
