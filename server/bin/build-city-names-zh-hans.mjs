import { createReadStream } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';

const [citiesFile, outputFile, ...alternateNamesFiles] = process.argv.slice(2);
if (!citiesFile || !outputFile || alternateNamesFiles.length === 0) {
  throw new Error('Usage: node build-city-names-zh-hans.mjs cities500.txt output.json alternateNamesV2.txt [...]');
}

const lines = (file) => createInterface({ input: createReadStream(file), crlfDelay: Infinity });
const cityIds = new Set();
for await (const line of lines(citiesFile)) {
  const [id] = line.split('\t', 1);
  if (/^[1-9]\d*$/.test(id)) {
    cityIds.add(id);
  }
}

const localePriority = new Map([
  ['zh-hans', 3],
  ['zh-cn', 2],
  ['zh', 1],
]);
const names = new Map();
for (const file of alternateNamesFiles) {
  for await (const line of lines(file)) {
    const [, id, locale, rawName, preferred, short, colloquial, historic, , until] = line.split('\t', 10);
    if (!cityIds.has(id) || !locale || colloquial === '1' || historic === '1' || until) {
      continue;
    }

    const language = localePriority.get(locale.toLowerCase());
    const name = rawName?.trim();
    if (!language || !name || name.length > 200 || !/\p{Script=Han}/u.test(name)) {
      continue;
    }

    const priority = language * 4 + (preferred === '1' ? 2 : 0) + (short === '1' ? 0 : 1);
    const previous = names.get(id);
    if (!previous || priority > previous.priority) {
      names.set(id, { priority, name });
    }
  }
}

if (names.size === 0) {
  throw new Error('No Chinese city names matched the supplied GeoNames files');
}

const cityNames = Object.fromEntries([...names].map(([id, { name }]) => [id, name]));
await writeFile(outputFile, JSON.stringify(cityNames) + '\n');
console.log(`Wrote ${names.size} Chinese city names`);
