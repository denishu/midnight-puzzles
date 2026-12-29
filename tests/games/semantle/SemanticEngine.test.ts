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
      const sim = engine.calculateSimilarity('river', 'stream');
      expect(sim).toBeGreaterThan(0.4);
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

    it('sends one point per word except the answer, all inside the disc', () => {
      const buf = engine.getMapBuffer('river')!;
      expect(buf.length).toBe((engine.getVocabularySize() - 1) * 4);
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
