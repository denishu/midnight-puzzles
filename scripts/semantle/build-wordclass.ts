/**
 * Build the Semantle word-class file from SCOWL/ESDB.
 *
 * Each vocab word gets one byte in data/dictionaries/semantle-wordclass.bin:
 *   0 = other   not in SCOWL (typos, foreign words, unlisted brands): a valid
 *               guess that never gets a rank
 *   1 = common  SCOWL has it in lowercase (bank, colour, arson)
 *   2 = proper  SCOWL has it only capitalised (Christmas, London, Microsoft)
 * Common and proper words hold ranks; hints skip proper words.
 *
 * The SCOWL list (size 80, US/UK/CA/AU spellings) is downloaded from
 * app.aspell.net into data/raw/ (gitignored) on first run and reused after.
 * The output file is committed, so the server never needs the list.
 *
 * Usage: npx ts-node -T scripts/semantle/build-wordclass.ts [--refresh]
 */
import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.join(__dirname, '../..');
const DICT = path.join(ROOT, 'data/dictionaries');
const RAW_DIR = path.join(ROOT, 'data/raw');
const LIST_PATH = path.join(RAW_DIR, 'scowl-80-en.txt');
const OUT_PATH = path.join(DICT, 'semantle-wordclass.bin');
const SCOWL_URL = 'https://app.aspell.net/create?' + [
  'max_size=80', 'spelling=US', 'spelling=GBs', 'spelling=GBz', 'spelling=CA', 'spelling=AU',
  'variant_level=4',   // "common" spelling variants; leaves out archaic and uncommon ones
  'diacritic=strip', 'download=wordlist', 'encoding=utf-8', 'format=inline',
].join('&');

export const WORD_OTHER = 0;
export const WORD_COMMON = 1;
export const WORD_PROPER = 2;

async function loadList(): Promise<string[]> {
  if (process.argv.includes('--refresh') || !fs.existsSync(LIST_PATH)) {
    console.log(`Downloading SCOWL list from ${SCOWL_URL}`);
    const resp = await fetch(SCOWL_URL);
    const text = await resp.text();
    // The site sometimes answers with its HTML form instead of the list; don't cache that.
    if (!resp.ok || !text.startsWith('Custom wordlist')) {
      throw new Error(`SCOWL download failed (HTTP ${resp.status}, got ${text.slice(0, 40).replace(/\s+/g, ' ')}…); try again`);
    }
    fs.mkdirSync(RAW_DIR, { recursive: true });
    fs.writeFileSync(LIST_PATH, text);
  }
  const lines = fs.readFileSync(LIST_PATH, 'utf-8').split(/\r?\n/);
  const sep = lines.findIndex(l => l.trim() === '---');
  if (sep < 0) throw new Error(`Unexpected SCOWL format in ${LIST_PATH} (no '---' header separator)`);
  console.log(lines.slice(0, 8).map(l => '  ' + l).join('\n'));
  return lines.slice(sep + 1).map(l => l.trim()).filter(Boolean);
}

async function main() {
  const vocab = fs.readFileSync(path.join(DICT, 'vocab-840b.txt'), 'utf-8').split('\n').map(w => w.trim()).filter(Boolean);
  const entries = await loadList();

  // The vocab is lowercase, so match case-insensitively. Lowercase entries win:
  // "march" (the verb) makes the word common even though "March" is also listed.
  const common = new Set(entries.filter(w => /^[a-z]+$/.test(w)));
  const proper = new Set(entries.filter(w => /^[A-Za-z]+$/.test(w)).map(w => w.toLowerCase()));

  const out = new Uint8Array(vocab.length);
  const counts = [0, 0, 0];
  vocab.forEach((w, i) => {
    const c = common.has(w) ? WORD_COMMON : proper.has(w) ? WORD_PROPER : WORD_OTHER;
    out[i] = c; counts[c]!++;
  });
  fs.writeFileSync(OUT_PATH, out);
  console.log(`\nWrote ${path.relative(ROOT, OUT_PATH)} (${out.length} bytes)`);
  console.log(`  common ${counts[1]}, proper ${counts[2]}, other ${counts[0]}`);

  // Every answer must be a common word (answers and hints should never be names or typos).
  const targets = fs.readFileSync(path.join(DICT, 'target-words-840b.txt'), 'utf-8')
    .split('\n').map(w => w.trim().toLowerCase()).filter(w => w && !w.startsWith('#'));
  const index = new Map(vocab.map((w, i) => [w, i]));
  const bad = targets.filter(w => out[index.get(w) ?? -1] !== WORD_COMMON);
  if (bad.length) {
    console.error(`  ${bad.length} answers are not common words: ${bad.join(', ')}`);
    process.exitCode = 1;
  } else {
    console.log(`  all ${targets.length} answers are common words`);
  }
}

main().catch(e => { console.error(e); process.exit(1); });
