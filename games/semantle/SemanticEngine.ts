import { Logger } from '../../core/utils/Logger';
import * as fsSync from 'fs';
import * as readline from 'readline';
import * as path from 'path';
import { decodeAngle, mapPosition, MAP_INT16_SCALE } from './semantleMap';

export interface WordSimilarity {
  word: string;
  similarity: number;
  rank?: number;
}

export interface SemanticData {
  targetWord: string;
  rankings: Map<string, number>; // word -> rank (1-1000)
  similarities: Map<string, number>; // word -> similarity score (0-1)
}

const VECTOR_DIM = 300;
const MAP_CACHE_SIZE = 2;

/** Insert into a small cache, dropping the oldest entry past MAP_CACHE_SIZE. */
function remember<V>(cache: Map<string, V>, key: string, value: V): void {
  cache.set(key, value);
  while (cache.size > MAP_CACHE_SIZE) cache.delete(cache.keys().next().value!);
}

const round4 = (v: number) => Math.round(v * 10000) / 10000;
const DICT_DIR = path.join(process.cwd(), 'data/dictionaries');

/** Word classes in semantle-wordclass.bin (see scripts/semantle/build-wordclass.ts). */
export const WORD_OTHER = 0;   // not in the dictionary: valid guess, never ranked
export const WORD_COMMON = 1;  // ranked; can be a hint
export const WORD_PROPER = 2;  // ranked; never a hint

/**
 * One consistent set of data files. Vectors, rankings and map angles must come
 * from the same set, or ranks and map positions won't agree.
 */
interface DataSet {
  name: string;
  vectors: string;
  rankings: string;
  angles: string;
  /** Word-class file; null = every word is common (ranked, hintable). */
  wordClass: string | null;
  /** Similarity at or above which an unranked guess is "tepid" rather than "cold". */
  tepid: number;
}

const DATA_SETS: Record<string, DataSet> = {
  // All-but-the-top vectors, ranking only dictionary words. The cut-off keeps
  // the same share of the vocab above it as 25% did with the legacy vectors.
  abtt: {
    name: 'abtt', vectors: 'vectors-840b-abtt.bin', rankings: 'rankings-840b-abtt.json',
    angles: 'semantle-angles-abtt.bin', wordClass: 'semantle-wordclass.bin', tepid: 0.155,
  },
  legacy: {
    name: 'legacy', vectors: 'vectors-840b.bin', rankings: 'rankings-840b.json',
    angles: 'semantle-angles.bin', wordClass: null, tepid: 0.25,
  },
};

/**
 * Pick the data set: SEMANTLE_DATA=legacy|abtt forces one (a rollback switch
 * that needs no code change); otherwise abtt if its vectors, rankings and word
 * classes are all present, else legacy.
 */
function chooseDataSet(): DataSet {
  const forced = process.env.SEMANTLE_DATA;
  if (forced && DATA_SETS[forced]) return DATA_SETS[forced]!;
  const a = DATA_SETS.abtt!;
  const present = [a.vectors, a.rankings, a.wordClass!].every(f => fsSync.existsSync(path.join(DICT_DIR, f)));
  return present ? a : DATA_SETS.legacy!;
}

/**
 * Semantic engine for calculating word similarity in Semantle.
 * 
 * Uses precomputed data for fast startup (file names per data set, see DATA_SETS):
 *   - vocab-840b.txt: 120k word vocabulary
 *   - vectors: Float32Array binary vectors (144 MB)
 *   - rankings: precomputed top-1000 rankings per target word
 *   - word classes (abtt only): which words may hold a rank, and which are proper nouns
 *   - map angles: fixed angle per word for the galaxy map
 * 
 * Falls back to old text-based vectors or mock data if no binary vectors are available.
 */
export class SemanticEngine {
  private logger: Logger;

  private dataSet: DataSet = chooseDataSet();
  /** Per-word class (WORD_*); null when every word is common. */
  private wordClass: Uint8Array | null = null;
  /** Number of words that may hold a rank (for the map's distance scale). */
  private rankableCount = 0;

  // New binary format
  private vocabWords: string[] = [];
  private vocabIndex: Map<string, number> = new Map(); // word -> index
  private vectors: Float32Array | null = null;
  private norms: Float32Array | null = null;

  // Precomputed rankings (target -> { word -> rank })
  private precomputedRankings: Map<string, Map<string, number>> = new Map();

  // Map (galaxy view): fixed angle per word, plus per-target caches. Each
  // cache holds the last MAP_CACHE_SIZE targets (today, and yesterday across
  // the UTC rollover).
  private angles: Uint16Array | null = null;
  private fullRankCache: Map<string, Uint32Array> = new Map();
  private mapBufferCache: Map<string, Buffer> = new Map();

  // Legacy support
  private wordVectors: Map<string, number[]> = new Map();
  private vocabulary: Set<string> = new Set();
  private wordPositions: Map<string, number> = new Map();

  constructor() {
    this.logger = new Logger('SemanticEngine');
  }

  /**
   * Initialize the semantic engine
   */
  async initialize(): Promise<void> {
    try {
      this.logger.info('Initializing semantic engine...');

      // Try new binary format first
      const loaded = this.loadBinaryData();
      if (loaded) {
        this.loadWordClasses();
        this.loadPrecomputedRankings();
        this.loadAngles();
        this.logger.info(`Semantic engine initialized with ${this.vocabWords.length} words (binary format, data set "${this.dataSet.name}", tepid ≥ ${this.dataSet.tepid})`);
        return;
      }

      // Fall back to old text format
      this.logger.info('Binary data not found, falling back to text vectors...');
      await this.loadLegacyVectors();
      this.logger.info(`Semantic engine initialized with ${this.vocabulary.size} words (legacy format)`);
    } catch (error) {
      this.logger.warn('Failed to load semantic data, using mock data:', error);
      this.loadMockData();
    }
  }

  // --- Binary format loading ---

  private loadBinaryData(): boolean {
    const vocabPath = path.join(DICT_DIR, 'vocab-840b.txt');
    const vectorsPath = path.join(DICT_DIR, this.dataSet.vectors);

    if (!fsSync.existsSync(vocabPath) || !fsSync.existsSync(vectorsPath)) {
      return false;
    }

    // Load vocabulary
    this.vocabWords = fsSync.readFileSync(vocabPath, 'utf-8')
      .split('\n').map(w => w.trim()).filter(w => w.length > 0);

    for (let i = 0; i < this.vocabWords.length; i++) {
      this.vocabIndex.set(this.vocabWords[i]!, i);
      this.vocabulary.add(this.vocabWords[i]!);
      this.wordPositions.set(this.vocabWords[i]!, i + 1);
    }

    // Load binary vectors
    const buf = fsSync.readFileSync(vectorsPath);
    this.vectors = new Float32Array(buf.buffer, buf.byteOffset, this.vocabWords.length * VECTOR_DIM);

    // Precompute norms
    this.norms = new Float32Array(this.vocabWords.length);
    for (let i = 0; i < this.vocabWords.length; i++) {
      let sum = 0;
      const offset = i * VECTOR_DIM;
      for (let j = 0; j < VECTOR_DIM; j++) {
        const v = this.vectors[offset + j]!;
        sum += v * v;
      }
      this.norms[i] = Math.sqrt(sum);
    }

    this.logger.info(`Loaded ${this.vocabWords.length} words from binary format`);
    return true;
  }

  /** Load word classes for the data set. Legacy (or a bad file) = every word common. */
  private loadWordClasses(): void {
    const n = this.vocabWords.length;
    this.rankableCount = n;
    if (!this.dataSet.wordClass) return;
    const buf = fsSync.readFileSync(path.join(DICT_DIR, this.dataSet.wordClass));
    if (buf.length !== n) {
      // Vectors/rankings of this set assume the filter, so don't run half-configured.
      throw new Error(`${this.dataSet.wordClass} has ${buf.length} entries but vocab has ${n}`);
    }
    this.wordClass = new Uint8Array(buf);
    this.rankableCount = this.wordClass.reduce((a, c) => a + (c === WORD_OTHER ? 0 : 1), 0);
    this.logger.info(`Loaded word classes: ${this.rankableCount} of ${n} words can be ranked`);
  }

  private classOf(i: number): number {
    return this.wordClass ? this.wordClass[i]! : WORD_COMMON;
  }

  /** Whether a word may hold a rank (common or proper). Unknown words: false. */
  isRankable(word: string): boolean {
    const i = this.vocabIndex.get(word.toLowerCase());
    return i !== undefined && this.classOf(i) !== WORD_OTHER;
  }

  /** Whether a word is a proper noun (ranked, but never given as a hint). */
  isProperNoun(word: string): boolean {
    const i = this.vocabIndex.get(word.toLowerCase());
    return i !== undefined && this.classOf(i) === WORD_PROPER;
  }

  /** Number of words that can hold a rank (all words on the legacy data set). */
  getRankableCount(): number {
    return this.rankableCount;
  }

  /** Similarity at or above which an unranked guess counts as tepid rather than cold. */
  getTepidThreshold(): number {
    return this.dataSet.tepid;
  }

  /** Name of the loaded data set ('abtt' or 'legacy'). */
  getDataSetName(): string {
    return this.dataSet.name;
  }

  private loadPrecomputedRankings(): void {
    const rankingsPath = path.join(DICT_DIR, this.dataSet.rankings);
    try {
      const data = JSON.parse(fsSync.readFileSync(rankingsPath, 'utf-8'));
      for (const [target, wordRanks] of Object.entries(data)) {
        const rankMap = new Map<string, number>();
        for (const [word, rank] of Object.entries(wordRanks as Record<string, number>)) {
          rankMap.set(word, rank);
        }
        this.precomputedRankings.set(target, rankMap);
      }
      this.logger.info(`Loaded precomputed rankings for ${this.precomputedRankings.size} target words`);
    } catch (e) {
      this.logger.warn('No precomputed rankings found');
    }
  }

  /** Load the fixed map angles. The map stays disabled if the file is missing or doesn't match the vocab. */
  private loadAngles(): void {
    const file = this.dataSet.angles;
    const anglesPath = path.join(DICT_DIR, file);
    if (!fsSync.existsSync(anglesPath)) {
      this.logger.warn(`${file} not found; map disabled`);
      return;
    }
    const buf = fsSync.readFileSync(anglesPath);
    if (buf.length !== this.vocabWords.length * 2) {
      this.logger.warn(`${file} has ${buf.length / 2} entries but vocab has ${this.vocabWords.length}; map disabled`);
      return;
    }
    // Copy into an aligned buffer; Buffer offsets from readFileSync aren't guaranteed to be even.
    this.angles = new Uint16Array(this.vocabWords.length);
    for (let i = 0; i < this.angles.length; i++) this.angles[i] = buf.readUInt16LE(i * 2);
    this.logger.info('Loaded map angles');
  }

  // --- Map (galaxy view) ---

  /** Whether the map can be shown (binary vectors and angles both loaded). */
  hasMap(): boolean {
    return this.angles !== null && this.vectors !== null;
  }

  /**
   * Rank of every vocab word against the target, indexed by vocab position:
   * 0 for the target, then 1, 2, ... counting only rankable words (so the top
   * 1000 match the rankings file). A non-rankable word gets the rank it would
   * take if it were rankable (one past the rankable words above it), so it
   * still lands in the right place on the map without displacing anyone.
   * ~130 ms, cached per target.
   */
  private fullRanking(target: string): Uint32Array | null {
    const cached = this.fullRankCache.get(target);
    if (cached) return cached;
    const t = this.vocabIndex.get(target);
    if (t === undefined || !this.vectors || !this.norms) return null;

    const n = this.vocabWords.length;
    const sims = new Float32Array(n);
    for (let i = 0; i < n; i++) sims[i] = this.cosineSimilarityBinary(t, i);
    sims[t] = 2; // the target always ranks first
    const order = new Uint32Array(n);
    for (let i = 0; i < n; i++) order[i] = i;
    // Ties break by vocab index, the same as scripts/semantle/precompute-rankings.ts.
    order.sort((a, b) => sims[b]! - sims[a]! || a - b);
    const rank = new Uint32Array(n);
    let next = 0; // rank the next rankable word takes
    for (let r = 0; r < n; r++) {
      const w = order[r]!;
      if (w === t || this.classOf(w) !== WORD_OTHER) rank[w] = next++;
      else rank[w] = Math.max(1, next);
    }

    remember(this.fullRankCache, target, rank);
    return rank;
  }

  /** Full rank (no 1000 cap) and map position of a guess, or null if the map is off or the word is unknown. */
  getMapPoint(targetWord: string, guessWord: string): { rank: number; x: number; y: number } | null {
    if (!this.angles) return null;
    const target = targetWord.toLowerCase();
    const w = this.vocabIndex.get(guessWord.toLowerCase());
    const rank = this.fullRanking(target);
    if (w === undefined || !rank) return null;
    const { x, y } = mapPosition(rank[w]!, decodeAngle(this.angles[w]!), this.rankableCount);
    return { rank: rank[w]!, x: round4(x), y: round4(y) };
  }

  /**
   * Background dots for the map: one Int16 (x, y) pair per rankable word,
   * little-endian, scaled by MAP_INT16_SCALE, in random order and without the
   * words or the target itself. Non-rankable words (typos, foreign words) are
   * left out: drawn near the answer they'd look like close words waiting to be
   * found, yet guessing them gives no rank. A non-rankable word the player
   * guesses still gets a position from getMapPoint. ~330 KB (abtt), cached per target.
   */
  getMapBuffer(targetWord: string): Buffer | null {
    const target = targetWord.toLowerCase();
    const cached = this.mapBufferCache.get(target);
    if (cached) return cached;
    const rank = this.angles ? this.fullRanking(target) : null;
    const t = this.vocabIndex.get(target);
    if (!rank || t === undefined) return null;

    const n = this.vocabWords.length;
    const ids: number[] = [];
    for (let i = 0; i < n; i++) if (i !== t && this.classOf(i) !== WORD_OTHER) ids.push(i);
    for (let i = ids.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    }
    const buf = Buffer.alloc(ids.length * 4);
    ids.forEach((w, k) => {
      const { x, y } = mapPosition(rank[w]!, decodeAngle(this.angles![w]!), this.rankableCount);
      buf.writeInt16LE(Math.round(x * MAP_INT16_SCALE), k * 4);
      buf.writeInt16LE(Math.round(y * MAP_INT16_SCALE), k * 4 + 2);
    });

    remember(this.mapBufferCache, target, buf);
    return buf;
  }

  // --- Core API ---

  /**
   * Get semantic similarity data for a target word
   */
  getSemanticData(targetWord: string): SemanticData {
    const target = targetWord.toLowerCase();
    const rankings = new Map<string, number>();
    const similarities = new Map<string, number>();

    const precomputed = this.precomputedRankings.get(target);
    if (precomputed) {
      for (const [word, rank] of precomputed.entries()) {
        rankings.set(word, rank);
        // Calculate actual similarity if we have vectors
        const sim = this.calculateSimilarity(target, word);
        similarities.set(word, sim > 0 ? sim : Math.max(0, 1 - (rank / 1000)));
      }
    } else if (this.vectors) {
      // Dynamic calculation for non-precomputed targets
      this.calculateDynamicSimilarities(target, rankings, similarities);
    }

    return { targetWord: target, rankings, similarities };
  }

  /**
   * Calculate similarity between two words
   */
  calculateSimilarity(word1: string, word2: string): number {
    const w1 = word1.toLowerCase();
    const w2 = word2.toLowerCase();

    // Use binary vectors if available
    if (this.vectors && this.norms) {
      const i1 = this.vocabIndex.get(w1);
      const i2 = this.vocabIndex.get(w2);
      if (i1 === undefined || i2 === undefined) return 0;
      return this.cosineSimilarityBinary(i1, i2);
    }

    // Legacy fallback
    const vec1 = this.wordVectors.get(w1);
    const vec2 = this.wordVectors.get(w2);
    if (!vec1 || !vec2) return 0;
    return this.cosineSimilarityArrays(vec1, vec2);
  }

  /**
   * Check if a word is in the vocabulary
   */
  isValidWord(word: string): boolean {
    return this.vocabulary.has(word.toLowerCase());
  }

  /**
   * Get the size of the vocabulary
   */
  getVocabularySize(): number {
    return this.vocabulary.size;
  }

  /**
   * Get the frequency ranking (position in vocab file) of a word
   */
  getWordFrequencyRank(word: string): number | null {
    return this.wordPositions.get(word.toLowerCase()) || null;
  }

  /**
   * Get word ranking for a target word
   */
  getWordRank(targetWord: string, guessWord: string): number | null {
    const precomputed = this.precomputedRankings.get(targetWord.toLowerCase());
    if (precomputed) {
      return precomputed.get(guessWord.toLowerCase()) || null;
    }
    // Dynamic fallback
    const data = this.getSemanticData(targetWord);
    return data.rankings.get(guessWord.toLowerCase()) || null;
  }

  /**
   * Get a hint word for the target.
   * Halving strategy: hint is roughly halfway between best rank and rank 1.
   */
  getHintWord(targetWord: string, bestRank: number | null, guessedWords: Set<string>): { word: string; rank: number } | null {
    const target = targetWord.toLowerCase();
    const rankings = this.precomputedRankings.get(target);
    if (!rankings) return null;

    const candidates = Array.from(rankings.entries())
      .filter(([word]) => word !== target && !guessedWords.has(word))
      .sort((a, b) => a[1] - b[1]);

    if (candidates.length === 0) return null;

    let targetRank: number;
    if (!bestRank || bestRank > 1000) {
      targetRank = 1000;
    } else if (bestRank <= 2) {
      targetRank = 1;
    } else {
      targetRank = Math.floor(bestRank / 2);
    }

    let bestIdx = 0;
    let bestDiff = Math.abs(candidates[0]![1] - targetRank);
    candidates.forEach((candidate, i) => {
      const diff = Math.abs(candidate[1] - targetRank);
      if (diff < bestDiff) {
        bestIdx = i;
        bestDiff = diff;
      }
    });

    // Never hint a proper noun: step one rank closer to the answer until the
    // pick is a common word. If every closer one is a proper noun, step outward.
    let pick = -1;
    for (let i = bestIdx; i >= 0 && pick < 0; i--) if (!this.isProperNoun(candidates[i]![0])) pick = i;
    for (let i = bestIdx + 1; i < candidates.length && pick < 0; i++) if (!this.isProperNoun(candidates[i]![0])) pick = i;
    if (pick < 0) return null;

    const best = candidates[pick]!;
    return { word: best[0], rank: best[1] };
  }

  // --- Similarity calculations ---

  private cosineSimilarityBinary(i1: number, i2: number): number {
    const vectors = this.vectors!;
    const norms = this.norms!;
    let dot = 0;
    const off1 = i1 * VECTOR_DIM;
    const off2 = i2 * VECTOR_DIM;
    for (let j = 0; j < VECTOR_DIM; j++) {
      dot += vectors[off1 + j]! * vectors[off2 + j]!;
    }
    const denom = norms[i1]! * norms[i2]!;
    return denom === 0 ? 0 : dot / denom;
  }

  private cosineSimilarityArrays(vec1: number[], vec2: number[]): number {
    if (vec1.length !== vec2.length) return 0;
    let dot = 0, n1 = 0, n2 = 0;
    for (let i = 0; i < vec1.length; i++) {
      dot += vec1[i]! * vec2[i]!;
      n1 += vec1[i]! * vec1[i]!;
      n2 += vec2[i]! * vec2[i]!;
    }
    const mag = Math.sqrt(n1) * Math.sqrt(n2);
    return mag === 0 ? 0 : dot / mag;
  }

  private calculateDynamicSimilarities(
    targetWord: string,
    rankings: Map<string, number>,
    similarities: Map<string, number>
  ): void {
    const targetIdx = this.vocabIndex.get(targetWord);
    if (targetIdx === undefined) return;

    const sims: Array<{ word: string; sim: number }> = [];
    for (let i = 0; i < this.vocabWords.length; i++) {
      if (i === targetIdx || this.classOf(i) === WORD_OTHER) continue;
      const sim = this.cosineSimilarityBinary(targetIdx, i);
      if (sim > 0) sims.push({ word: this.vocabWords[i]!, sim });
    }

    sims.sort((a, b) => b.sim - a.sim);
    for (let r = 0; r < Math.min(1000, sims.length); r++) {
      rankings.set(sims[r]!.word, r + 1);
      similarities.set(sims[r]!.word, sims[r]!.sim);
    }
  }

  // --- Legacy loading ---

  private async loadLegacyVectors(): Promise<void> {
    const filePath = path.join(DICT_DIR, 'semantic-vectors.txt');
    const fileStream = fsSync.createReadStream(filePath);
    const rl = readline.createInterface({ input: fileStream, crlfDelay: Infinity });

    let count = 0;
    const maxWords = 100000;

    for await (const line of rl) {
      if (count >= maxWords) break;
      if (!line.trim()) continue;
      const parts = line.split(' ');
      const word = parts[0];
      if (word && /^[a-zA-Z]+$/.test(word)) {
        const vector = parts.slice(1).map(Number);
        if (vector.length > 0 && !vector.some(isNaN)) {
          this.wordVectors.set(word, vector);
          this.vocabulary.add(word);
          this.wordPositions.set(word, count + 1);
          count++;
        }
      }
    }
    this.logger.info(`Loaded ${count} legacy word vectors`);
  }

  private loadMockData(): void {
    this.logger.info('Loading mock semantic data');
    const mockWords = ['cat','dog','animal','pet','kitten','puppy','feline','canine',
      'house','home','building','structure','water','river','ocean','sea'];
    mockWords.forEach(w => this.vocabulary.add(w));

    this.precomputedRankings.set('cat', new Map([
      ['kitten',1],['feline',2],['pet',3],['animal',8],['dog',15],['puppy',25]
    ]));
    this.precomputedRankings.set('house', new Map([
      ['home',1],['building',2],['dwelling',3],['residence',5],['structure',12]
    ]));
  }
}
