# Reverse Geocoding

Immich supports local [Reverse Geocoding](https://en.wikipedia.org/wiki/Reverse_geocoding) using data from the [GeoNames](https://www.geonames.org/) geographical database. This data is loaded into the Postgres database on each minor version upgrade, allowing all queries to be run on your own server.

## Extraction

During Exif Extraction, assets with latitudes and longitudes are reverse geocoded to determine their City, State, and Country.

### Chinese city names

The server can use an optional `city-names.zh-Hans.json` file in its GeoNames data directory (`/build/geodata` in Docker). The file maps GeoNames IDs to Chinese city names. Cities without an entry use the original GeoNames name.

Generate the file from the extracted [GeoNames downloads](https://download.geonames.org/export/dump/). You can use the worldwide alternate names file or pass multiple country-specific alternate names files. For places in China, the generator also accepts untagged Han-script aliases from GeoNames as a fallback. Traditional Chinese names can be used when these sources provide no other Chinese name.

```sh
node server/bin/build-city-names-zh-hans.mjs cities500.txt city-names.zh-Hans.json alternateNamesV2.txt
```

Mount the generated file read-only at `/build/geodata/city-names.zh-Hans.json` and restart the server. Existing photos keep their saved city until their metadata is extracted again. The selected names apply to all users on the server.

To include the reviewed additional names from the Immich map tiles, append `server/bin/city-names-zh-hans-osm.tsv` to the generator command. The source tile for each name is in the supplemental file. Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright).

## Usage

Data from a reverse geocode is displayed in the image details, and used in [Smart Search](/features/searching.md).

<img src={require('./img/reverse-geocoding-mobile3.webp').default} width='33%' title='Reverse Geocoding' />
<img src={require('./img/reverse-geocoding-mobile1.webp').default} width='33%' title='Reverse Geocoding' />
<img src={require('./img/reverse-geocoding-mobile2.webp').default} width='33%' title='Reverse Geocoding' />
