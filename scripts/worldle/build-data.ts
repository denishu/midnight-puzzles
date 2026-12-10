/**
 * Build Worldle data from the raw downloads in data/raw/ (gitignored):
 *   - data/raw/mledoze-countries.json            https://github.com/mledoze/countries (ODbL)
 *   - data/raw/ne_10m_admin_0_countries.geojson  Natural Earth 1:10m Admin-0 (public domain)
 *
 * Outputs (committed):
 *   - data/geography/countries.json        ISO-2 keyed: name, aliases, lat/lng, area, inAnswerPool
 *   - data/geography/shapes/<iso>.svg|png  north-up silhouettes, 512x512
 * Review output (gitignored):
 *   - tmp/worldle-sheets/sheet-N.png       contact sheets for checking shapes by eye
 *
 * Hand-maintained inputs live in data/geography/worldle-overrides.json.
 *
 * Usage: npm run build:worldle-data
 */
import fs from 'fs';
import path from 'path';
import { Resvg } from '@resvg/resvg-js';
import { normalizeCountryName as norm } from '../../games/worldle/normalize';
import { CountryGraph } from '../../games/travle/CountryGraph';

type Pos = [number, number]; // [lon, lat]
type Polygon = Pos[][];      // outer ring + holes
interface BBox { minLon: number; maxLon: number; minLat: number; maxLat: number }
interface Part { poly: Polygon; bbox: BBox; area: number }

const ROOT = process.cwd();
const RAW = path.join(ROOT, 'data/raw');
const GEO = path.join(ROOT, 'data/geography');
const SHAPES = path.join(GEO, 'shapes');
const SHEETS = path.join(ROOT, 'tmp/worldle-sheets');

const SIZE = 512;
const PAD = 24;
const MIN_STEP_PX = 0.6;   // drop vertices closer than this to the previous kept one
const FILL = '#111111';
const PNG_BG = '#f4f4f5';  // light card so the shape is visible in Discord dark mode

const overrides = JSON.parse(fs.readFileSync(path.join(GEO, 'worldle-overrides.json'), 'utf8'));
const mledoze: any[] = JSON.parse(fs.readFileSync(path.join(RAW, 'mledoze-countries.json'), 'utf8'));
const ne = JSON.parse(fs.readFileSync(path.join(RAW, 'ne_10m_admin_0_countries.geojson'), 'utf8'));
const travle: string[] = Object.keys(JSON.parse(fs.readFileSync(path.join(GEO, 'country-adjacency.json'), 'utf8')));

// ---------------------------------------------------------------------------
// 1. Names and aliases
// ---------------------------------------------------------------------------

// alias -> owner. Lower priority number wins; ties between different countries
// make the alias ambiguous, and it is dropped.
const aliasOwner = new Map<string, { iso: string; prio: number }>();
const ambiguous = new Set<string>();
function addAlias(raw: string, iso: string, prio: number): void {
  const a = norm(raw);
  if (a.length <= 2 && prio >= 3) return; // skip 2-letter codes from altSpellings ("IN", "IS", "NO"...)
  if (!a) return;
  const cur = aliasOwner.get(a);
  if (!cur || prio < cur.prio) { aliasOwner.set(a, { iso, prio }); ambiguous.delete(a); return; }
  if (cur.prio === prio && cur.iso !== iso) ambiguous.add(a);
}

const byIso = new Map<string, any>();
for (const c of mledoze) byIso.set(c.cca2.toLowerCase(), c);

// Lookup used to map Travle's names to ISO codes.
const lookup = new Map<string, string>();
for (const c of mledoze) {
  for (const n of [c.name.common, c.name.official, ...c.altSpellings]) {
    if (!lookup.has(norm(n))) lookup.set(norm(n), c.cca2.toLowerCase());
  }
}
for (const [iso, list] of Object.entries(overrides.extraAliases as Record<string, string[]>)) {
  for (const n of list) lookup.set(norm(n), iso);
}
function travleIso(name: string): string {
  const iso = lookup.get(norm(name));
  if (!iso) throw new Error(`Travle country "${name}" has no ISO match; add it to extraAliases`);
  return iso;
}

for (const c of mledoze) {
  const iso = c.cca2.toLowerCase();
  addAlias(c.name.common, iso, 0);
  addAlias(c.name.official, iso, 2);
  for (const s of c.altSpellings) addAlias(s, iso, 3);
}
for (const name of travle) addAlias(name, travleIso(name), 1);
for (const [canonical, list] of Object.entries(CountryGraph.ALIAS_MAP)) {
  const iso = travleIso(canonical);
  for (const a of list) addAlias(a, iso, 1);
}
for (const [iso, list] of Object.entries(overrides.extraAliases as Record<string, string[]>)) {
  for (const a of list) addAlias(a, iso, 1);
}
for (const a of ambiguous) aliasOwner.delete(a);

// ---------------------------------------------------------------------------
// 2. Shapes: gather Natural Earth polygons per ISO-2
// ---------------------------------------------------------------------------

function bboxOf(ring: Pos[]): BBox {
  const b = { minLon: Infinity, maxLon: -Infinity, minLat: Infinity, maxLat: -Infinity };
  for (const [lon, lat] of ring) {
    if (lon < b.minLon) b.minLon = lon; if (lon > b.maxLon) b.maxLon = lon;
    if (lat < b.minLat) b.minLat = lat; if (lat > b.maxLat) b.maxLat = lat;
  }
  return b;
}
/** Relative area via the sinusoidal (equal-area) projection: x = lon·cos(lat), y = lat. */
function approxArea(ring: Pos[]): number {
  const r = Math.PI / 180;
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [lon1, lat1] = ring[j]!; const [lon2, lat2] = ring[i]!;
    const x1 = lon1 * Math.cos(lat1 * r), x2 = lon2 * Math.cos(lat2 * r);
    s += x1 * lat2 - x2 * lat1;
  }
  return Math.abs(s / 2);
}

const partsByIso = new Map<string, Part[]>();
const mergeShapes: Record<string, string> = overrides.mergeShapes;
for (const f of ne.features) {
  const p = f.properties;
  let iso: string | undefined = mergeShapes[p.ADM0_A3];
  if (!iso && p.ISO_A2_EH && p.ISO_A2_EH !== '-99') iso = String(p.ISO_A2_EH).toLowerCase();
  if (!iso) continue;
  const g = f.geometry;
  const polys: Polygon[] = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
  const list = partsByIso.get(iso) || [];
  for (const poly of polys) list.push({ poly, bbox: bboxOf(poly[0]!), area: approxArea(poly[0]!) });
  partsByIso.set(iso, list);
}

/** Gap between two bounding boxes in km (0 if they overlap), antimeridian-aware. */
function gapKm(a: BBox, b: BBox): number {
  const latGap = Math.max(0, b.minLat - a.maxLat, a.minLat - b.maxLat);
  let lonGap = Infinity;
  for (const s of [-360, 0, 360]) {
    lonGap = Math.min(lonGap, Math.max(0, b.minLon + s - a.maxLon, a.minLon - (b.maxLon + s)));
  }
  const midLat = ((a.minLat + a.maxLat) / 2 + (b.minLat + b.maxLat) / 2) / 2;
  const kx = 111.32 * Math.cos(midLat * Math.PI / 180);
  return Math.hypot(latGap * 111.32, lonGap * kx);
}

/**
 * Keep the largest polygon plus anything chained to it within `linkKm`.
 * This keeps archipelagos (Indonesia, Philippines) and nearby islands (Corsica,
 * Tasmania) while dropping distant overseas parts (French Guiana, Hawaii).
 */
function keptParts(parts: Part[], linkKm: number): Part[] {
  const sorted = [...parts].sort((a, b) => b.area - a.area);
  const kept: Part[] = [sorted[0]!];
  let rest = sorted.slice(1);
  let changed = true;
  while (changed) {
    changed = false;
    const next: Part[] = [];
    for (const p of rest) {
      if (kept.some(k => gapKm(k.bbox, p.bbox) <= linkKm)) { kept.push(p); changed = true; }
      else next.push(p);
    }
    rest = next;
  }
  return kept;
}

/** Centre of the kept parts' combined bbox, handling the antimeridian. */
function centreOf(parts: Part[]): { lon: number; lat: number } {
  let lons = parts.flatMap(p => [p.bbox.minLon, p.bbox.maxLon]);
  const lats = parts.flatMap(p => [p.bbox.minLat, p.bbox.maxLat]);
  if (Math.max(...lons) - Math.min(...lons) > 180) lons = lons.map(l => (l < 0 ? l + 360 : l));
  let lon = (Math.min(...lons) + Math.max(...lons)) / 2;
  if (lon > 180) lon -= 360;
  return { lon, lat: (Math.min(...lats) + Math.max(...lats)) / 2 };
}

/** Lambert azimuthal equal-area projection centred on (lon0, lat0); north up. */
function projector(lon0: number, lat0: number): (p: Pos) => [number, number] {
  const r = Math.PI / 180;
  const sin0 = Math.sin(lat0 * r), cos0 = Math.cos(lat0 * r);
  return ([lon, lat]) => {
    const dl = (lon - lon0) * r, phi = lat * r;
    const cosc = sin0 * Math.sin(phi) + cos0 * Math.cos(phi) * Math.cos(dl);
    const k = Math.sqrt(2 / (1 + cosc));
    const x = k * Math.cos(phi) * Math.sin(dl);
    const y = k * (cos0 * Math.sin(phi) - sin0 * Math.cos(phi) * Math.cos(dl));
    return [x, -y]; // SVG y grows downward
  };
}

function buildPath(parts: Part[]): string {
  const { lon, lat } = centreOf(parts);
  const proj = projector(lon, lat);
  const rings = parts.flatMap(p => p.poly.map(ring => ring.map(proj)));

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const ring of rings) for (const [x, y] of ring) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  const scale = (SIZE - 2 * PAD) / Math.max(maxX - minX, maxY - minY);
  const ox = (SIZE - (maxX - minX) * scale) / 2 - minX * scale;
  const oy = (SIZE - (maxY - minY) * scale) / 2 - minY * scale;

  const out: string[] = [];
  for (const ring of rings) {
    const pts: [number, number][] = [];
    for (const [x, y] of ring) {
      const px = x * scale + ox, py = y * scale + oy;
      const last = pts[pts.length - 1];
      if (!last || Math.hypot(px - last[0], py - last[1]) >= MIN_STEP_PX) pts.push([px, py]);
    }
    if (pts.length < 3) {
      // Tiny islands collapse to a point: draw them as a small dot so they stay visible.
      const [px, py] = pts[0]!;
      out.push(`M${(px - 1).toFixed(1)} ${py.toFixed(1)}h2v1h-2Z`);
      continue;
    }
    out.push('M' + pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L') + 'Z');
  }
  return out.join('');
}

/** The silhouette <path>; an optional outline thickens tiny islands. */
const pathEl = (d: string, strokePx = 0) =>
  `<path fill="${FILL}" fill-rule="evenodd"` +
  (strokePx > 0 ? ` stroke="${FILL}" stroke-width="${strokePx}" stroke-linejoin="round"` : '') +
  ` d="${d}"/>`;

const svgOf = (d: string, strokePx: number, bg?: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIZE} ${SIZE}" width="${SIZE}" height="${SIZE}">` +
  (bg ? `<rect width="${SIZE}" height="${SIZE}" fill="${bg}"/>` : '') +
  `${pathEl(d, strokePx)}</svg>`;

// ---------------------------------------------------------------------------
// 3. Write outputs
// ---------------------------------------------------------------------------

fs.mkdirSync(SHAPES, { recursive: true });
fs.mkdirSync(SHEETS, { recursive: true });
for (const f of fs.readdirSync(SHAPES)) fs.unlinkSync(path.join(SHAPES, f));

const pool = new Set<string>([
  ...mledoze.filter(c => c.independent === true).map(c => c.cca2.toLowerCase()),
  ...overrides.extraAnswerPool,
]);
for (const iso of overrides.excludeFromAnswerPool) pool.delete(iso);

const countries: Record<string, any> = {};
const paths = new Map<string, string>();
const missingShapes: string[] = [];
let totalPng = 0;

for (const iso of [...byIso.keys()].sort()) {
  const c = byIso.get(iso);
  const parts = partsByIso.get(iso);
  const name = c.name.common;
  if (parts && parts.length) {
    const linkKm = overrides.linkKm[iso] ?? overrides.defaultLinkKm;
    const d = buildPath(keptParts(parts, linkKm));
    paths.set(iso, d);
    const stroke = overrides.strokePx[iso] ?? 0;
    fs.writeFileSync(path.join(SHAPES, `${iso}.svg`), svgOf(d, stroke));
    const png = new Resvg(svgOf(d, stroke, PNG_BG)).render().asPng();
    fs.writeFileSync(path.join(SHAPES, `${iso}.png`), png);
    totalPng += png.length;
  } else {
    missingShapes.push(`${iso} ${name}`);
  }
  const nameKey = norm(name);
  const aliases = [...aliasOwner.entries()]
    .filter(([a, o]) => o.iso === iso && a !== nameKey)
    .map(([a]) => a)
    .sort();
  countries[iso] = {
    name,
    aliases,
    lat: c.latlng[0],
    lng: c.latlng[1],
    area: c.area,
    inAnswerPool: pool.has(iso) && paths.has(iso),
    hasShape: paths.has(iso),
  };
}

fs.writeFileSync(path.join(GEO, 'countries.json'), JSON.stringify(countries, null, 2) + '\n');

// Contact sheets: 8x6 grid per sheet, answer-pool countries first.
const order = Object.keys(countries)
  .filter(iso => paths.has(iso))
  .sort((a, b) => Number(countries[b].inAnswerPool) - Number(countries[a].inAnswerPool) || a.localeCompare(b));
const COLS = 8, ROWS = 6, CELL = 200, PER = COLS * ROWS;
for (let s = 0; s * PER < order.length; s++) {
  const chunk = order.slice(s * PER, (s + 1) * PER);
  const cells = chunk.map((iso, i) => {
    const x = (i % COLS) * CELL, y = Math.floor(i / COLS) * CELL;
    const k = (CELL - 30) / SIZE;
    const c = countries[iso];
    return `<g transform="translate(${x},${y})">` +
      `<rect x="2" y="2" width="${CELL - 4}" height="${CELL - 4}" fill="${c.inAnswerPool ? '#ffffff' : '#e4e4e7'}"/>` +
      `<g transform="translate(15,2) scale(${k})">${pathEl(paths.get(iso)!, overrides.strokePx[iso] ?? 0)}</g>` +
      `<text x="${CELL / 2}" y="${CELL - 8}" font-size="13" text-anchor="middle" font-family="Arial">${iso} ${c.name.replace(/&/g, '&amp;')}</text></g>`;
  }).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${COLS * CELL}" height="${ROWS * CELL}">` +
    `<rect width="100%" height="100%" fill="#a1a1aa"/>${cells}</svg>`;
  fs.writeFileSync(path.join(SHEETS, `sheet-${s + 1}.png`), new Resvg(svg).render().asPng());
}

const inPool = Object.values(countries).filter((c: any) => c.inAnswerPool).length;
console.log(`countries.json: ${Object.keys(countries).length} entries, ${inPool} in answer pool`);
console.log(`shapes: ${paths.size} (PNG total ${(totalPng / 1024 / 1024).toFixed(2)} MB)`);
console.log(`missing shapes: ${missingShapes.join(', ') || 'none'}`);
console.log(`ambiguous aliases dropped: ${[...ambiguous].join(', ') || 'none'}`);
console.log(`contact sheets: ${SHEETS}`);
