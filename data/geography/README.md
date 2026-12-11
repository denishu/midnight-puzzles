# Geography Data

## Travle
- `country-adjacency.json` - Country border adjacency graph (hand-edited; lowercase names → neighbours)

## Worldle
- `countries.json` - 250 countries/territories keyed by ISO 3166-1 alpha-2: display name,
  normalised aliases, centre lat/lng, area (km²), `inAnswerPool`, `hasShape`.
  The answer pool is the 194 independent countries plus Kosovo and Palestine (same set as Travle).
- `shapes/<iso>.svg` / `shapes/<iso>.png` - 512×512 north-up silhouettes (PNG has a light
  background for Discord). Named by ISO code, so **never serve these statically**: that
  would leak the answer.
- `worldle-overrides.json` - hand-maintained build inputs (merged shapes, extra aliases,
  per-country island-link distances, outline widths for tiny island nations).

### Rebuilding
1. Download the sources into `data/raw/` (gitignored):
   - `mledoze-countries.json` from https://raw.githubusercontent.com/mledoze/countries/master/countries.json
   - `ne_10m_admin_0_countries.geojson` from https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_0_countries.geojson
2. Run `npm run build:worldle-data`.
3. Check the contact sheets in `tmp/worldle-sheets/` by eye.

### Attribution
- Country names, aliases and coordinates: [mledoze/countries](https://github.com/mledoze/countries),
  licensed under the [ODbL](https://opendatacommons.org/licenses/odbl/1-0/).
- Shapes: Made with [Natural Earth](https://www.naturalearthdata.com/) (public domain).
- Flags in the Activity (`web/worldle/flags/`): [Twemoji](https://github.com/jdecked/twemoji),
  graphics licensed under [CC-BY 4.0](https://creativecommons.org/licenses/by/4.0/).
  Re-download with `npm run fetch:worldle-flags`.
