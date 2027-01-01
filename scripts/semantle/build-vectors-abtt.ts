/**
 * Build post-processed Semantle vectors ("all-but-the-top", Mu & Viswanath, ICLR 2018).
 *
 * Raw GloVe vectors share a few directions that mostly encode how common a
 * word is, which makes filler words (there, that, even) look mildly similar to
 * every answer. This removes them:
 *   1. subtract the mean vector from every word;
 *   2. find the top D principal components (directions of greatest variance)
 *      over the SAMPLE most frequent words;
 *   3. remove each word's component along those directions.
 *
 * Reads  data/dictionaries/vocab-840b.txt, vectors-840b.bin
 * Writes data/dictionaries/vectors-840b-abtt.bin (same layout: Float32, N x 300)
 *
 * Deterministic: a fixed seed for power iteration, so rebuilding gives the
 * same file.
 *
 * Usage: npx ts-node -T scripts/semantle/build-vectors-abtt.ts [--d 2] [--sample 30000]
 */
import * as fs from 'fs';
import * as path from 'path';

const DIM = 300;
const DICT = path.join(__dirname, '../../data/dictionaries');
const args = process.argv.slice(2);
const arg = (name: string, def: number) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? Number(args[i + 1]) : def;
};
const D = arg('d', 2);
const SAMPLE = arg('sample', 30000);
const ITERS = 300;

const t0 = Date.now();
const log = (m: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s] ${m}`);

const vocab = fs.readFileSync(path.join(DICT, 'vocab-840b.txt'), 'utf-8').split('\n').map(w => w.trim()).filter(Boolean);
const N = vocab.length;
const buf = fs.readFileSync(path.join(DICT, 'vectors-840b.bin'));
if (buf.length !== N * DIM * 4) throw new Error(`vectors-840b.bin is ${buf.length} bytes, expected ${N * DIM * 4}`);
// Copy: the output must not alias the input buffer.
const X = new Float32Array(N * DIM);
X.set(new Float32Array(buf.buffer, buf.byteOffset, N * DIM));
log(`loaded ${N} vectors`);

// 1. Centre.
const mean = new Float64Array(DIM);
for (let i = 0; i < N; i++) for (let j = 0; j < DIM; j++) mean[j] += X[i * DIM + j]!;
for (let j = 0; j < DIM; j++) mean[j] /= N;
for (let i = 0; i < N; i++) for (let j = 0; j < DIM; j++) X[i * DIM + j] -= mean[j]!;
log(`subtracted mean (norm ${Math.hypot(...mean).toFixed(3)})`);

// 2. Covariance of the most frequent words (the vocab is in frequency order).
const S = Math.min(SAMPLE, N);
const C = new Float64Array(DIM * DIM);
for (let i = 0; i < S; i++) {
  const o = i * DIM;
  for (let a = 0; a < DIM; a++) {
    const xa = X[o + a]!;
    for (let b = a; b < DIM; b++) C[a * DIM + b] += xa * X[o + b]!;
  }
}
for (let a = 0; a < DIM; a++) for (let b = 0; b < a; b++) C[a * DIM + b] = C[b * DIM + a]!;

// Top D components by power iteration with deflation.
let seed = 42;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32) - 0.5;
const comps: Float64Array[] = [];
let total = 0;
for (let a = 0; a < DIM; a++) total += C[a * DIM + a]!;
for (let d = 0; d < D; d++) {
  let v = new Float64Array(DIM).map(() => rand());
  let eig = 0;
  for (let it = 0; it < ITERS; it++) {
    const w = new Float64Array(DIM);
    for (let a = 0; a < DIM; a++) { let s = 0; for (let b = 0; b < DIM; b++) s += C[a * DIM + b]! * v[b]!; w[a] = s; }
    for (const u of comps) { let p = 0; for (let a = 0; a < DIM; a++) p += w[a]! * u[a]!; for (let a = 0; a < DIM; a++) w[a] -= p * u[a]!; }
    eig = Math.hypot(...w);
    v = w.map(x => x / eig);
  }
  comps.push(v);
  log(`component ${d + 1}: ${(100 * eig / total).toFixed(1)}% of variance`);
}

// 3. Remove the components.
for (let i = 0; i < N; i++) {
  const o = i * DIM;
  for (const u of comps) {
    let p = 0;
    for (let a = 0; a < DIM; a++) p += X[o + a]! * u[a]!;
    for (let a = 0; a < DIM; a++) X[o + a] -= p * u[a]!;
  }
}

const out = path.join(DICT, 'vectors-840b-abtt.bin');
fs.writeFileSync(out, Buffer.from(X.buffer));
log(`wrote ${path.basename(out)} (${(X.byteLength / 1e6).toFixed(0)} MB, D=${D}, sample=${S})`);
