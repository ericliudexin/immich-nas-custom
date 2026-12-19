import { createReadStream } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';

const [citiesFile, outputFile, ...alternateNamesFiles] = process.argv.slice(2);
if (!citiesFile || !outputFile || alternateNamesFiles.length === 0) {
  throw new Error('Usage: node build-city-names-zh-hans.mjs cities500.txt output.json alternateNamesV2.txt [...]');
}

const lines = (file) => createInterface({ input: createReadStream(file), crlfDelay: Infinity });
const cityCountries = new Map();
for await (const line of lines(citiesFile)) {
  const [id, , , , , , , , country] = line.split('\t', 9);
  if (/^[1-9]\d*$/.test(id)) {
    cityCountries.set(id, country);
  }
}

const localePriority = new Map([
  ['zh-hans', 3],
  ['zh-cn', 2],
  ['zh', 1],
  ['zh-hant', -1],
  ['zh-tw', -1],
  ['zh-hk', -1],
]);
const names = new Map();
for (const file of alternateNamesFiles) {
  for await (const line of lines(file)) {
    const [, id, locale, rawName, preferred, short, colloquial, historic, , until] = line.split('\t', 10);
    if (!cityCountries.has(id) || locale === undefined || colloquial === '1' || historic === '1' || until) {
      continue;
    }

    const name = rawName?.trim();
    if (!name || name.length > 200 || !/\p{Script=Han}/u.test(name)) {
      continue;
    }

    const untaggedChineseName = locale === '' && cityCountries.get(id) === 'CN' && /^[\p{Script=Han}·]+$/u.test(name);
    const language = localePriority.get(locale.toLowerCase()) ?? (untaggedChineseName ? 0 : undefined);
    if (language === undefined) {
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
