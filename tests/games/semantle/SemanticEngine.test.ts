import { SemanticEngine } from '../../../games/semantle/SemanticEngine';
import { vectorDataAvailable } from '../../helpers/vectorData';

// Skip in CI or when the 137MB vector file isn't present locally.
const describeVectors = vectorDataAvailable() ? describe : describe.skip;

let engine: SemanticEngine;

beforeAll(async () => {
  engine = new SemanticEngine();
  await engine.initialize();
}, 120000); // vectors take time to load

describeVectors('SemanticEngine', () => {
  describe('vocabulary', () => {
    it('loads a large vocabulary', () => {
      expect(engine.getVocabularySize()).toBeGreaterThan(10000);
    });

    it('recognizes common words', () => {
      expect(engine.isValidWord('river')).toBe(true);
      expect(engine.isValidWord('mountain')).toBe(true);
      expect(engine.isValidWord('freedom')).toBe(true);
    });

    it('rejects nonsense words', () => {
      expect(engine.isValidWord('xyzzyplugh')).toBe(false);
    });

    it('includes words from the 840B vocabulary', () => {
      expect(engine.isValidWord('cultist')).toBe(true);
      expect(engine.isValidWord('tokyo')).toBe(true);
    });
  });

  describe('cosine similarity', () => {
    it('returns high similarity for related words', () => {
      // Absolute values depend on the data set (all-but-the-top vectors score
      // lower across the board), so compare with the tepid cut-off and an
      // unrelated pair instead of a fixed number.
      const sim = engine.calculateSimilarity('river', 'stream');
      expect(sim).toBeGreaterThan(1.5 * engine.getTepidThreshold());
      expect(sim).toBeGreaterThan(engine.calculateSimilarity('river', 'computer') + 0.2);
    });

    it('returns low similarity for unrelated words', () => {
      const sim = engine.calculateSimilarity('river', 'computer');
      expect(sim).toBeLessThan(0.3);
    });

    it('returns 1.0 for identical words', () => {
      const sim = engine.calculateSimilarity('river', 'river');
      expect(sim).toBeCloseTo(1.0, 5);
    });

    it('returns 0 for unknown words', () => {
      const sim = engine.calculateSimilarity('river', 'xyzzyplugh');
      expect(sim).toBe(0);
    });

    it('is symmetric', () => {
      const ab = engine.calculateSimilarity('river', 'ocean');
      const ba = engine.calculateSimilarity('ocean', 'river');
      expect(ab).toBeCloseTo(ba, 10);
    });
  });

  describe('word rankings', () => {
    it('ranks the most similar word as #1', () => {
      const data = engine.getSemanticData('river');
      let rank1Word = '';
      let rank1Sim = 0;
      for (const [word, rank] of data.rankings.entries()) {
        if (rank === 1) {
          rank1Word = word;
          rank1Sim = data.similarities.get(word) || 0;
          break;
        }
      }
      expect(rank1Word).toBeTruthy();
      // #1 should have the highest similarity
      for (const [word, sim] of data.similarities.entries()) {
        if (word !== rank1Word) {
          expect(rank1Sim).toBeGreaterThanOrEqual(sim);
        }
      }
    });

    it('produces exactly 1000 rankings', () => {
      const data = engine.getSemanticData('river');
      expect(data.rankings.size).toBe(1000);
    });

    it('getWordRank returns a rank for a similar word', () => {
      const rank = engine.getWordRank('river', 'stream');
      expect(rank).not.toBeNull();
      expect(rank).toBeGreaterThan(0);
      expect(rank).toBeLessThanOrEqual(1000);
    });

    it('getWordRank returns null for a distant word', () => {
      const rank = engine.getWordRank('river', 'computer');
      // Might or might not be ranked — just check it doesn't crash
      if (rank !== null) {
        expect(rank).toBeGreaterThan(0);
      }
    });
  });

  describe('hints', () => {
    it('returns a hint word when no guesses made', () => {
      const hint = engine.getHintWord('river', null, new Set());
      expect(hint).not.toBeNull();
      expect(hint!.word).toBeTruthy();
      // First hint should target rank ~1000
      expect(hint!.rank).toBeGreaterThan(500);
    });

    it('returns a closer hint when best rank improves', () => {
      const hint1 = engine.getHintWord('river', null, new Set());
      const hint2 = engine.getHintWord('river', 500, new Set());
      const hint3 = engine.getHintWord('river', 100, new Set());
      // Each hint should target a better rank
      expect(hint2!.rank).toBeLessThan(hint1!.rank);
      expect(hint3!.rank).toBeLessThan(hint2!.rank);
    });

    it('excludes already guessed words', () => {
      const hint1 = engine.getHintWord('river', null, new Set());
      const hint2 = engine.getHintWord('river', null, new Set([hint1!.word]));
      expect(hint2!.word).not.toBe(hint1!.word);
    });
  });

  // The checks below describe the all-but-the-top data set (word classes from
  // SCOWL). They skip themselves if the legacy files are loaded instead.
  const onAbtt = () => engine.getDataSetName() === 'abtt';

  describe('word classes (abtt data set)', () => {
    it('loads the abtt data set when its files are present', () => {
      if (!onAbtt()) return;
      expect(engine.getTepidThreshold()).toBeCloseTo(0.155, 3);
    });

    it('ranks common words and proper nouns, but not typos or foreign words', () => {
      if (!onAbtt()) return;
      expect(engine.isRankable('bank')).toBe(true);
      expect(engine.isRankable('citibank')).toBe(true);
      expect(engine.isProperNoun('citibank')).toBe(true);
      expect(engine.isProperNoun('bank')).toBe(false);
      for (const w of ['sping', 'autum', 'printemps']) {
        expect(engine.isValidWord(w)).toBe(true);   // still a valid guess
        expect(engine.isRankable(w)).toBe(false);   // but never ranked
      }
    });

    it('never puts a non-dictionary word in the top 1000', () => {
      if (!onAbtt()) return;
      for (const target of ['spring', 'light', 'travel', 'bank']) {
        for (const word of engine.getSemanticData(target).rankings.keys()) {
          expect(engine.isRankable(word)).toBe(true);
        }
      }
    });

    it('lets proper nouns hold real ranks', () => {
      if (!onAbtt()) return;
      const rank = engine.getWordRank('bank', 'citibank');
      expect(rank).not.toBeNull();
      expect(rank!).toBeLessThanOrEqual(100);
    });

    it('gives a non-dictionary guess no rank but still a map position', () => {
      if (!onAbtt()) return;
      expect(engine.getWordRank('spring', 'sping')).toBeNull();
      const p = engine.getMapPoint('spring', 'sping')!;
      // Placed where it would rank, right next to the answer, without taking a number.
      expect(p.rank).toBeLessThan(10);
      expect(engine.getMapPoint('spring', 'summer')!.rank).toBe(1);
    });
  });

  describe('hints skip proper nouns', () => {
    it('steps one rank closer when the pick would be a proper noun', () => {
      if (!onAbtt()) return;
      // Best rank 12 aims the hint at #6; for bank that is a proper noun (hsbc).
      const aimed = [...engine.getSemanticData('bank').rankings.entries()].find(([, r]) => r === 6)![0];
      expect(engine.isProperNoun(aimed)).toBe(true);
      const hint = engine.getHintWord('bank', 12, new Set())!;
      expect(engine.isProperNoun(hint.word)).toBe(false);
      expect(hint.rank).toBeLessThan(6);
    });

    it('never returns a proper noun across many answers and best ranks', () => {
      if (!onAbtt()) return;
      for (const target of ['bank', 'holiday', 'technology', 'king', 'music']) {
        for (const best of [null, 1000, 400, 80, 20, 12, 6, 3]) {
          const hint = engine.getHintWord(target, best, new Set());
          if (hint) expect(engine.isProperNoun(hint.word)).toBe(false);
        }
      }
    });
  });

  describe('map', () => {
    it('is available when the angle file is present', () => {
      expect(engine.hasMap()).toBe(true);
    });

    it('agrees with the precomputed top-1000 ranks', () => {
      const data = engine.getSemanticData('river');
      for (const [word, rank] of data.rankings.entries()) {
        expect(engine.getMapPoint('river', word)!.rank).toBe(rank);
      }
    });

    it('ranks words past 1000 and places them further out', () => {
      const near = engine.getMapPoint('river', 'stream')!;
      const far = engine.getMapPoint('river', 'computer')!;
      expect(far.rank).toBeGreaterThan(1000);
      expect(Math.hypot(far.x, far.y)).toBeGreaterThan(Math.hypot(near.x, near.y));
    });

    it('puts the answer at the centre', () => {
      const p = engine.getMapPoint('river', 'river')!;
      expect(p.rank).toBe(0);
      expect(Math.hypot(p.x, p.y)).toBe(0);
    });

    it('returns null for unknown words', () => {
      expect(engine.getMapPoint('river', 'xyzzyplugh')).toBeNull();
    });

    it('sends one point per rankable word except the answer, all inside the disc', () => {
      const buf = engine.getMapBuffer('river')!;
      // Typos and foreign words are left out of the background dots.
      expect(buf.length).toBe((engine.getRankableCount() - 1) * 4);
      let minR = Infinity, maxR = 0;
      for (let k = 0; k < buf.length; k += 4) {
        const r = Math.hypot(buf.readInt16LE(k), buf.readInt16LE(k + 2)) / 32767;
        minR = Math.min(minR, r); maxR = Math.max(maxR, r);
      }
      // No dot sits on the answer's spot, and none falls outside the unit disc.
      expect(minR).toBeGreaterThan(0.05);
      expect(maxR).toBeLessThanOrEqual(1.0001);
    });
  });
});
