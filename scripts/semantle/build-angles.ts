/**
 * Semantle map, Phase 1: word layout + test maps.
 *
 * Builds a FIXED angle for every vocabulary word (Pimantle-style), so related
 * words share an angle and form arms. The angle never depends on the answer;
 * each day only the distance from the centre (the word's rank) changes.
 *
 * Layout:
 *   1. Spherical k-means on the most frequent words -> ~500 topic groups.
 *   2. Order the groups around the circle so neighbours are similar
 *      (nearest-neighbour chain, then 2-opt).
 *   3. Split each group into sub-groups, ordered the same way from the side
 *      facing the previous group to the side facing the next one, so an arm
 *      has internal structure instead of being one straight line.
 *   4. Each group/sub-group gets an arc sized by its word count; words inside a
 *      sub-group are ordered toward whichever neighbour they lean to.
 *
 * Display (done per day by the server, previewed here):
 *   distance = log(1 + rank) / log(1 + N); angle += TWIST * distance (spiral arms).
 *
 * Outputs:
 *   data/dictionaries/semantle-angles.bin   Uint16 per word (angle / 2π * 65535). Server-only.
 *   tmp/semantle-maps/<answer>.png          game view (left) + review view (right)
 *
 * Usage:
 *   npx ts-node -T scripts/semantle/build-angles.ts [--clusters 500] [--sample 20000]
 *     [--iters 12] [--twist 0.8] [--reuse]   (--reuse skips the layout and reads the angle file)
 *     [--abtt]   use vectors-840b-abtt.bin; write semantle-angles-abtt.bin and tmp/semantle-maps-abtt/
 */
import * as fs from 'fs';
import * as path from 'path';
import { Resvg } from '@resvg/resvg-js';

const DIM = 300;
const ROOT = process.cwd();
const DICT = path.join(ROOT, 'data/dictionaries');
const TAU = Math.PI * 2;

const args = process.argv.slice(2);
// --abtt: lay out the all-but-the-top vectors into a separate angle file, so
// the live map keeps using the current one until the engine switches over.
const ABTT = args.includes('--abtt');
const VECTORS_FILE = ABTT ? 'vectors-840b-abtt.bin' : 'vectors-840b.bin';
const ANGLES_FILE = path.join(DICT, ABTT ? 'semantle-angles-abtt.bin' : 'semantle-angles.bin');
const OUT_DIR = path.join(ROOT, ABTT ? 'tmp/semantle-maps-abtt' : 'tmp/semantle-maps');
const arg = (name: string, def: number) => {
  const i = args.indexOf('--' + name);
  return i >= 0 ? Number(args[i + 1]) : def;
};
const K = arg('clusters', 500);
const SAMPLE = arg('sample', 20000);
const ITERS = arg('iters', 12);
const TWIST = arg('twist', 0.8);           // radians of spiral from centre to edge
const REUSE = args.includes('--reuse');
const SUB_SIZE = 40;                        // ~words per sub-group
const SUB_MAX = 24;

/** Sample answers and hand-picked words from their different meanings. */
const SAMPLES: Record<string, string[]> = {
  fire: ['flame', 'blaze', 'campfire', 'fired', 'gunfire', 'shooting', 'firefighter'],
  bank: ['river', 'riverbank', 'shore', 'loan', 'deposit', 'banker'],
  spring: ['summer', 'bloom', 'coil', 'sprung', 'fountain', 'rain'],
  bat: ['cricket', 'baseball', 'vampire', 'cave', 'wing'],
  light: ['lamp', 'bright', 'heavy', 'weight', 'feather'],
  plant: ['factory', 'reactor', 'flower', 'tree', 'seed'],
  court: ['judge', 'trial', 'tennis', 'basketball', 'palace'],
  pitch: ['baseball', 'throw', 'tone', 'soccer', 'tar', 'sales'],
  ocean: ['sea', 'wave', 'beach', 'fish'],
  bread: ['butter', 'loaf', 'toast', 'flour'],
};
const SIM_GUESSES = 22;
const LABEL_BEST = 10;
const REVIEW_TOP = 25;

// --- Load + normalise ---------------------------------------------------------

const t0 = Date.now();
const log = (msg: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s] ${msg}`);

const vocab = fs.readFileSync(path.join(DICT, 'vocab-840b.txt'), 'utf-8').split('\n').map(w => w.trim()).filter(Boolean);
const N = vocab.length;
const index = new Map(vocab.map((w, i) => [w, i] as const));
const raw = fs.readFileSync(path.join(DICT, VECTORS_FILE));
// readFileSync gives us our own copy, so normalising in place is safe.
const U = new Float32Array(raw.buffer, raw.byteOffset, N * DIM);
for (let i = 0; i < N; i++) {
  const o = i * DIM;
  let s = 0;
  for (let j = 0; j < DIM; j++) s += U[o + j]! * U[o + j]!;
  const inv = s > 0 ? 1 / Math.sqrt(s) : 0;
  for (let j = 0; j < DIM; j++) U[o + j]! *= inv;
}
log(`loaded and normalised ${N} words`);

function dot(A: Float32Array, a: number, B: Float32Array, b: number): number {
  const oa = a * DIM, ob = b * DIM;
  let s = 0;
  for (let j = 0; j < DIM; j++) s += A[oa + j]! * B[ob + j]!;
  return s;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- Clustering helpers ---------------------------------------------------------

/**
 * Spherical k-means over the given words (indices into U). Returns centroids
 * (k × DIM, unit length) and each word's group.
 */
function kmeans(words: number[], k: number, iters: number, seed: number, verbose = false): { C: Float32Array; assign: Int32Array } {
  const rand = mulberry32(seed);
  const M = words.length;
  const C = new Float32Array(k * DIM);
  const picked = new Set<number>();
  while (picked.size < k) picked.add(Math.floor(rand() * M));
  [...picked].forEach((m, c) => C.set(U.subarray(words[m]! * DIM, (words[m]! + 1) * DIM), c * DIM));

  const assign = new Int32Array(M).fill(-1);
  for (let it = 0; it < iters; it++) {
    let changed = 0;
    for (let m = 0; m < M; m++) {
      let best = 0, bestDot = -Infinity;
      for (let c = 0; c < k; c++) {
        const d = dot(U, words[m]!, C, c);
        if (d > bestDot) { bestDot = d; best = c; }
      }
      if (assign[m] !== best) { assign[m] = best; changed++; }
    }
    C.fill(0);
    const counts = new Int32Array(k);
    for (let m = 0; m < M; m++) {
      const c = assign[m]!, o = c * DIM, ow = words[m]! * DIM;
      counts[c]!++;
      for (let j = 0; j < DIM; j++) C[o + j]! += U[ow + j]!;
    }
    let empty = 0;
    for (let c = 0; c < k; c++) {
      const o = c * DIM;
      if (counts[c] === 0) {
        const w = words[Math.floor(rand() * M)]!;
        C.set(U.subarray(w * DIM, (w + 1) * DIM), o);
        empty++;
        continue;
      }
      let s = 0;
      for (let j = 0; j < DIM; j++) s += C[o + j]! * C[o + j]!;
      const inv = 1 / Math.sqrt(s);
      for (let j = 0; j < DIM; j++) C[o + j]! *= inv;
    }
    if (verbose) log(`k-means iter ${it + 1}/${iters}: ${changed} reassigned, ${empty} empty groups reseeded`);
    if (changed < M * 0.002) break;
  }
  return { C, assign };
}

/**
 * Order k groups so neighbours are similar, by nearest-neighbour chain + 2-opt.
 * `closed` = a ring (top level); otherwise an open path from the group most
 * like `startPull` (the previous neighbour) toward the one most like `endPull`.
 */
function orderGroups(C: Float32Array, k: number, closed: boolean, startPull?: (c: number) => number): number[] {
  if (k <= 1) return k === 1 ? [0] : [];
  const SM = new Float32Array(k * k);
  for (let a = 0; a < k; a++) for (let b = a; b < k; b++) { const s = dot(C, a, C, b); SM[a * k + b] = s; SM[b * k + a] = s; }
  const S = (a: number, b: number) => SM[a * k + b]!;
  let first = 0;
  if (startPull) { let best = -Infinity; for (let c = 0; c < k; c++) if (startPull(c) > best) { best = startPull(c); first = c; } }
  const tour = [first];
  const used = new Uint8Array(k); used[first] = 1;
  while (tour.length < k) {
    const last = tour[tour.length - 1]!;
    let best = -1, bestS = -Infinity;
    for (let c = 0; c < k; c++) if (!used[c] && S(last, c) > bestS) { bestS = S(last, c); best = c; }
    tour.push(best); used[best] = 1;
  }
  // 2-opt. For an open path the first element stays fixed and there's no wrap edge.
  const edge = (i: number) => (closed ? (i + 1) % k : i + 1);
  for (let pass = 0; pass < 100; pass++) {
    let improved = false;
    for (let i = 0; i < k - 1; i++) {
      for (let j = i + 2; j < k; j++) {
        if (closed && i === 0 && j === k - 1) continue;
        const a = tour[i]!, b = tour[i + 1]!, c = tour[j]!;
        const dIdx = edge(j);
        const hasD = dIdx < k;
        const d = hasD ? tour[dIdx]! : -1;
        const gain = S(a, c) - S(a, b) + (hasD ? S(b, d) - S(c, d) : 0);
        if (gain > 1e-6) {
          for (let l = i + 1, r = j; l < r; l++, r--) { const t = tour[l]!; tour[l] = tour[r]!; tour[r] = t; }
          improved = true;
        }
      }
    }
    if (!improved) break;
  }
  return tour;
}

// --- Fixed layout -------------------------------------------------------------

function buildFixedAngles(): Float32Array {
  const sample = Array.from({ length: Math.min(SAMPLE, N) }, (_, i) => i);
  log(`top level: ${K} groups from the ${sample.length} most frequent words`);
  const { C } = kmeans(sample, K, ITERS, 12345, true);

  // Every word joins its nearest top-level group.
  const group = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    let best = 0, bestDot = -Infinity;
    for (let c = 0; c < K; c++) { const d = dot(U, i, C, c); if (d > bestDot) { bestDot = d; best = c; } }
    group[i] = best;
  }
  const members: number[][] = Array.from({ length: K }, () => []);
  for (let i = 0; i < N; i++) members[group[i]!]!.push(i);
  log(`assigned all words; group sizes ${Math.min(...members.map(m => m.length))}–${Math.max(...members.map(m => m.length))}`);

  const ring = orderGroups(C, K, true);
  log('ordered top-level groups around the ring');

  const angles = new Float32Array(N);
  let start = 0;
  let subTotal = 0;
  for (let p = 0; p < K; p++) {
    const g = ring[p]!, prev = ring[(p - 1 + K) % K]!, next = ring[(p + 1) % K]!;
    const ws = members[g]!;
    const arc = (ws.length / N) * TAU;
    const subK = Math.max(1, Math.min(SUB_MAX, Math.round(ws.length / SUB_SIZE)));
    subTotal += subK;

    // Sub-groups ordered from the side facing `prev` to the side facing `next`.
    const sub = subK > 1 ? kmeans(ws, subK, 8, 1000 + g) : { C: C.slice(g * DIM, (g + 1) * DIM), assign: new Int32Array(ws.length) };
    const order = orderGroups(sub.C, subK, false, c => dot(sub.C, c, C, prev) - dot(sub.C, c, C, next));
    const subMembers: number[][] = Array.from({ length: subK }, () => []);
    ws.forEach((w, m) => subMembers[sub.assign[m]!]!.push(w));

    let s0 = start;
    for (let q = 0; q < order.length; q++) {
      const sg = order[q]!;
      const sw = subMembers[sg]!;
      if (sw.length === 0) continue;
      const subArc = (sw.length / ws.length) * arc;
      // Lean toward the neighbouring sub-groups (or the neighbouring top-level group at the ends).
      const before = q > 0 ? (w: number) => dot(U, w, sub.C, order[q - 1]!) : (w: number) => dot(U, w, C, prev);
      const after = q < order.length - 1 ? (w: number) => dot(U, w, sub.C, order[q + 1]!) : (w: number) => dot(U, w, C, next);
      const keyed = sw.map(w => ({ w, key: after(w) - before(w) })).sort((x, y) => x.key - y.key);
      keyed.forEach(({ w }, r) => { angles[w] = s0 + ((r + 0.5) / keyed.length) * subArc; });
      s0 += subArc;
    }
    start += arc;
  }
  log(`split into ${subTotal} sub-groups`);
  return angles;
}

function writeAngles(angles: Float32Array): void {
  const q = new Uint16Array(N);
  for (let i = 0; i < N; i++) q[i] = Math.round((((angles[i]! % TAU) + TAU) % TAU) / TAU * 65535);
  fs.writeFileSync(ANGLES_FILE, Buffer.from(q.buffer));
  log(`wrote ${path.relative(ROOT, ANGLES_FILE)} (${(q.byteLength / 1024).toFixed(0)} KB)`);
}

function readAngles(): Float32Array {
  const buf = fs.readFileSync(ANGLES_FILE);
  const q = new Uint16Array(buf.buffer, buf.byteOffset, N);
  const a = new Float32Array(N);
  for (let i = 0; i < N; i++) a[i] = (q[i]! / 65535) * TAU;
  return a;
}

// --- Per-answer ranking -----------------------------------------------------------

/** rank[w] = 0 for the answer, 1 for its nearest word, ... N-1; order = words by rank. */
function rankAll(t: number): { rank: Uint32Array; order: Uint32Array } {
  const sims = new Float32Array(N);
  for (let i = 0; i < N; i++) sims[i] = dot(U, t, U, i);
  sims[t] = 2;
  const order = new Uint32Array(N);
  for (let i = 0; i < N; i++) order[i] = i;
  order.sort((x, y) => sims[y]! - sims[x]!);
  const rank = new Uint32Array(N);
  for (let r = 0; r < N; r++) rank[order[r]!] = r;
  return { rank, order };
}

/**
 * A plausible set of guesses for the game view: the hand-picked words plus
 * words at log-spread ranks (5 to 30,000), like a player closing in.
 */
function simulatedGuesses(t: number, order: Uint32Array, test: number[]): number[] {
  const rand = mulberry32(t * 7 + 3);
  const set = new Set<number>(test);
  while (set.size < SIM_GUESSES) {
    const r = Math.round(Math.exp(Math.log(5) + rand() * (Math.log(30000) - Math.log(5))));
    set.add(order[r]!);
  }
  return [...set];
}

// --- Rendering ------------------------------------------------------------------

const PANEL = 1200;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

/**
 * Suite palette (web/shared/tokens.css, web/landing/styles.css) and Semantle's
 * existing guess-tier colours (web/semantle/index.html), so the map matches.
 */
const THEME = {
  bg: 'hsl(250, 45%, 10%)',          // --bg
  bgElev: 'hsl(250, 42%, 13%)',      // --bg-elev
  fg: 'hsl(260, 20%, 95%)',          // --fg
  muted: 'hsl(250, 20%, 70%)',       // --muted
  glow: 'rgb(168, 85, 247)',         // landing .hero-glow / --primary
};
function tierColor(rank: number): string {
  if (rank <= 10) return '#ef4444';               // hot
  if (rank <= 100) return '#f59e0b';              // warm
  if (rank <= 1000) return '#a855f7';             // ranked
  if (rank <= 10000) return '#60a5fa';            // tepid
  return 'hsl(250, 15%, 55%)';                    // cold (a touch lighter than the list's, to show on the sky)
}

/**
 * Game view in the suite palette: every word is a faint lavender dot, guesses
 * are glowing tier-coloured dots, the answer is a white dot in a purple glow.
 */
function nightSky(x0: number, top: number, c: number, pos: (w: number) => [number, number], rank: Uint32Array, order: Uint32Array, guesses: number[]): string {
  let out =
    `<defs>` +
    // Same purple glow as the landing hero, centred on the answer.
    `<radialGradient id="sky${x0}" cx="50%" cy="50%" r="55%"><stop offset="0%" stop-color="${THEME.glow}" stop-opacity="0.16"/><stop offset="70%" stop-color="${THEME.glow}" stop-opacity="0"/></radialGradient>` +
    `<filter id="glow${x0}" x="-200%" y="-200%" width="500%" height="500%"><feGaussianBlur stdDeviation="5"/></filter>` +
    `</defs>` +
    `<rect x="${x0}" y="${top}" width="${PANEL}" height="${PANEL}" fill="${THEME.bg}"/>` +
    `<rect x="${x0}" y="${top}" width="${PANEL}" height="${PANEL}" fill="url(#sky${x0})"/>`;

  // Background words: plain round lavender (--muted) dots, all alike, so a
  // dot's look never encodes anything but its position.
  const dot = (x: number, y: number, r: number) =>
    `M${(x - r).toFixed(1)} ${y.toFixed(1)}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;
  // Fainter with distance so the crowded outer ring recedes. Distance already
  // shows rank, so the fade gives nothing extra away.
  // Smooth fade: 24 thin bands, opacity falling linearly with radius (log rank)
  // from 0.6 at the centre to 0.26 at the edge, so there are no visible steps.
  const STEPS = 24;
  const fades = Array.from({ length: STEPS }, (_, i) => ({
    hi: i === STEPS - 1 ? N - 1 : Math.round(Math.exp(((i + 1) / STEPS) * Math.log(N - 1))),
    opacity: +(0.6 - (0.34 * (i + 0.5)) / STEPS).toFixed(3),
  }));
  let lo = 1;
  for (const f of fades) {
    const dotParts: string[] = [];
    for (let r = lo; r <= f.hi; r++) {
      const [x, y] = pos(order[r]!);
      dotParts.push(dot(x, y, 1.1));
    }
    out += `<path d="${dotParts.join('')}" fill="${THEME.muted}" fill-opacity="${f.opacity}"/>`;
    lo = f.hi + 1;
  }

  // The answer: a purple glow plus a white dot at the centre.
  out += `<circle cx="${x0 + c}" cy="${top + c}" r="20" fill="${THEME.glow}" fill-opacity="0.6" filter="url(#glow${x0})"/>`;
  out += `<circle cx="${x0 + c}" cy="${top + c}" r="7" fill="${THEME.fg}"/>`;

  // Guesses: glow + core; labels for the 10 best, nudged apart when they collide.
  const best = [...guesses].sort((a, b) => rank[a]! - rank[b]!).slice(0, LABEL_BEST);
  for (const w of guesses) {
    const [x, y] = pos(w);
    const col = tierColor(rank[w]!);
    out += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="9" fill="${col}" fill-opacity="0.75" filter="url(#glow${x0})"/>`;
    out += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4.5" fill="${col}" stroke="${THEME.bg}" stroke-width="1"/>`;
  }
  const placed: Array<{ x: number; y: number; w: number; h: number }> = [];
  const hits = (b: { x: number; y: number; w: number; h: number }) => placed.some(p => b.x < p.x + p.w && b.x + b.w > p.x && b.y < p.y + p.h && b.y + b.h > p.y);
  for (const w of best) {
    const [x, y] = pos(w);
    const text = `${vocab[w]} #${rank[w]}`;
    const tw = text.length * 7.6, th = 17;
    // Try right, left, above, below, then further out, until it doesn't overlap.
    const offsets = [[11, -6], [-11 - tw, -6], [-tw / 2, -26], [-tw / 2, 10], [11, -24], [11, 12], [-11 - tw, -24], [-11 - tw, 12]];
    let box = { x: x + 11, y: y - 6 - th / 2, w: tw, h: th };
    for (const [dx, dy] of offsets) {
      const cand = { x: x + dx!, y: y + dy! - th / 2, w: tw, h: th };
      if (!hits(cand)) { box = cand; break; }
    }
    placed.push(box);
    out += `<text x="${box.x.toFixed(1)}" y="${(box.y + th - 4).toFixed(1)}" font-size="15" fill="${THEME.fg}" font-family="Nunito, Arial" paint-order="stroke" stroke="${THEME.bg}" stroke-width="3">${esc(vocab[w]!)} <tspan fill="${THEME.muted}">#${rank[w]}</tspan></text>`;
  }
  return out;
}

function panel(x0: number, title: string, angles: Float32Array, rank: Uint32Array, order: Uint32Array, mode: 'game' | 'review', marks: number[]): string {
  const c = PANEL / 2, Rmax = PANEL / 2 - 50, top = 70;
  const L = Math.log(1 + N);
  const pos = (w: number): [number, number] => {
    const d = Math.log(1 + rank[w]!) / L;
    const a = angles[w]! + TWIST * d;
    return [x0 + c + d * Rmax * Math.cos(a), top + c - d * Rmax * Math.sin(a)];
  };
  let out = `<text x="${x0 + c}" y="40" font-size="26" fill="#e5e7eb" text-anchor="middle" font-family="Arial">${esc(title)}</text>`;
  if (mode === 'game') return out + nightSky(x0, top, c, pos, rank, order, marks);
  for (const rr of [10, 100, 1000, 10000]) {
    const r = (Math.log(1 + rr) / L) * Rmax;
    out += `<circle cx="${x0 + c}" cy="${top + c}" r="${r.toFixed(1)}" fill="none" stroke="#ffffff" stroke-opacity="0.10"/>`;
    out += `<text x="${x0 + c + 4}" y="${(top + c - r - 4).toFixed(1)}" font-size="13" fill="#6b7280" font-family="Arial">#${rr}</text>`;
  }

  // Background: every word as a faint dot. In the game view all one colour (no
  // hint of rank tiers); in the review view tinted by tier to show the arms.
  const bands = mode === 'game'
    ? [{ lo: 1, hi: N - 1, color: '#7c7fb8', opacity: 0.32, s: 1.4 }]
    : [
        { lo: 1001, hi: N - 1, color: '#6b6fa8', opacity: 0.32, s: 1.3 },
        { lo: 101, hi: 1000, color: '#a855f7', opacity: 0.8, s: 2.2 },
        { lo: 11, hi: 100, color: '#fbbf24', opacity: 0.95, s: 3 },
        { lo: 1, hi: 10, color: '#ef4444', opacity: 1, s: 4 },
      ];
  for (const b of bands) {
    const parts: string[] = [];
    for (let r = b.lo; r <= b.hi; r++) {
      const [x, y] = pos(order[r]!);
      parts.push(`M${x.toFixed(1)} ${y.toFixed(1)}h${b.s}v${b.s}h-${b.s}z`);
    }
    out += `<path d="${parts.join('')}" fill="${b.color}" fill-opacity="${b.opacity}"/>`;
  }
  out += `<text x="${x0 + c}" y="${top + c + 9}" font-size="26" fill="#fde047" text-anchor="middle">★</text>`;

  if (mode === 'game') {
    // Guesses: bright tier-coloured dots with a white ring; only the 10 best labelled.
    const best = new Set([...marks].sort((a, b) => rank[a]! - rank[b]!).slice(0, LABEL_BEST));
    for (const w of marks) {
      const [x, y] = pos(w);
      out += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="6" fill="${tierColor(rank[w]!)}" stroke="#ffffff" stroke-width="1.5"/>`;
      if (best.has(w)) out += `<text x="${(x + 9).toFixed(1)}" y="${(y + 5).toFixed(1)}" font-size="15" fill="#f9fafb" font-family="Arial">${esc(vocab[w]!)} <tspan fill="#9ca3af">#${rank[w]}</tspan></text>`;
    }
  } else {
    const labelled = new Set<number>();
    const label = (w: number, color: string, weight: string) => {
      if (labelled.has(w)) return; labelled.add(w);
      const [x, y] = pos(w);
      out += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4" fill="${color}"/>`;
      out += `<text x="${(x + 6).toFixed(1)}" y="${(y + 4).toFixed(1)}" font-size="13" font-weight="${weight}" fill="${color}" font-family="Arial">${esc(vocab[w]!)} <tspan fill="#9ca3af" font-weight="normal">#${rank[w]}</tspan></text>`;
    };
    for (const w of marks) label(w, '#22d3ee', 'bold');
    for (let r = 1; r <= REVIEW_TOP; r++) label(order[r]!, '#f9fafb', 'normal');
  }
  return out;
}

function renderMap(word: string, angles: Float32Array, rank: Uint32Array, order: Uint32Array, guesses: number[], test: number[]): void {
  const W = PANEL * 2, H = PANEL + 90;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">` +
    `<rect width="100%" height="100%" fill="${THEME.bg}"/>` +
    `<line x1="${PANEL}" y1="0" x2="${PANEL}" y2="${H}" stroke="#ffffff" stroke-opacity="0.15"/>` +
    panel(0, `"${word}" — game view (${guesses.length} simulated guesses, ${LABEL_BEST} best labelled)`, angles, rank, order, 'game', guesses) +
    panel(PANEL, `"${word}" — review view (top ${REVIEW_TOP} + test words labelled)`, angles, rank, order, 'review', test) +
    `<text x="20" y="${H - 16}" font-size="15" fill="#9ca3af" font-family="Arial">★ answer · distance = rank (log) · twist ${TWIST} rad · guess colours: red ≤10, gold ≤100, purple ≤1000, blue ≤10000, grey beyond · cyan (right) = hand-picked test words</text>` +
    `</svg>`;
  fs.writeFileSync(path.join(OUT_DIR, `${word}.png`), new Resvg(svg, { font: { loadSystemFonts: true }, fitTo: { mode: 'zoom', value: 2 } }).render().asPng());
}

// --- Main -----------------------------------------------------------------------

fs.mkdirSync(OUT_DIR, { recursive: true });
let angles: Float32Array;
if (REUSE && fs.existsSync(ANGLES_FILE)) {
  angles = readAngles();
  log(`reused ${path.relative(ROOT, ANGLES_FILE)}`);
} else {
  angles = buildFixedAngles();
  writeAngles(angles);
  angles = readAngles(); // render from the quantised values the server will use
}

const deg = (a: number) => ((((a * 180) / Math.PI) % 360) + 360) % 360;
for (const [word, testWords] of Object.entries(SAMPLES)) {
  const t = index.get(word);
  if (t === undefined) { log(`skip "${word}": not in vocab`); continue; }
  const { rank, order } = rankAll(t);
  const test = testWords.map(w => index.get(w)).filter((i): i is number => i !== undefined);
  renderMap(word, angles, rank, order, simulatedGuesses(t, order, test), test);
  const top5 = Array.from({ length: 5 }, (_, r) => order[r + 1]!).map(w => `${vocab[w]} ${deg(angles[w]!).toFixed(1)}°`).join(', ');
  log(`${word}: top 5 at ${top5}`);
}
log(`maps written to ${path.relative(ROOT, OUT_DIR)}`);
