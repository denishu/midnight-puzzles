/**
 * Download Twemoji flag SVGs for every country in data/geography/countries.json
 * into web/worldle/flags/<iso>.svg (committed, served statically).
 *
 * Source: https://github.com/jdecked/twemoji (graphics CC-BY 4.0).
 * Countries without a Twemoji flag are skipped; the client falls back to the
 * two-letter emoji text for those.
 *
 * Flag files are named by ISO code on purpose: a flag is only shown for a
 * country the player already guessed (or the answer after the game ends), so
 * the filename gives nothing away. Do NOT do this for silhouettes.
 *
 * Usage: npm run fetch:worldle-flags
 */
import fs from 'fs';
import path from 'path';

const ROOT = process.cwd();
const OUT = path.join(ROOT, 'web/worldle/flags');
const BASE = 'https://cdn.jsdelivr.net/gh/jdecked/twemoji@latest/assets/svg/';

/** 'fr' -> '1f1eb-1f1f7' (regional indicator code points, Twemoji's file naming). */
function codepoints(iso: string): string {
  return [...iso.toUpperCase()].map(ch => (0x1f1e6 + ch.charCodeAt(0) - 65).toString(16)).join('-');
}

async function main(): Promise<void> {
  const countries = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/geography/countries.json'), 'utf8')) as Record<string, { name: string }>;
  fs.mkdirSync(OUT, { recursive: true });

  const missing: string[] = [];
  let bytes = 0;
  const isos = Object.keys(countries).sort();
  // Small batches: polite to the CDN, still quick.
  for (let i = 0; i < isos.length; i += 10) {
    await Promise.all(isos.slice(i, i + 10).map(async iso => {
      const resp = await fetch(BASE + codepoints(iso) + '.svg');
      if (!resp.ok) { missing.push(`${iso} ${countries[iso]!.name}`); return; }
      const svg = await resp.text();
      if (!svg.trimStart().startsWith('<svg')) { missing.push(`${iso} ${countries[iso]!.name} (not an SVG)`); return; }
      fs.writeFileSync(path.join(OUT, `${iso}.svg`), svg);
      bytes += svg.length;
    }));
  }

  console.log(`flags: ${isos.length - missing.length}/${isos.length} (${(bytes / 1024).toFixed(0)} KB) -> ${path.relative(ROOT, OUT)}`);
  console.log(`no Twemoji flag: ${missing.sort().join(', ') || 'none'}`);
}

main().catch(e => { console.error(e); process.exit(1); });
