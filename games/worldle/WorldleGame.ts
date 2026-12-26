import { WorldleCountries } from './WorldleCountries';
import {
  CompassDirection,
  arrowFor,
  compassDirection,
  haversineKm,
  proximityPercent,
  proximitySquares,
} from './geo';
import { PUZZLE_EPOCH_UTC } from '../../core/utils/puzzleNumber';

/** Guesses allowed before the game is lost. */
export const MAX_GUESSES = 6;

/** A single recorded guess and its feedback. */
export interface WorldleGuess {
  iso: string;
  name: string;
  /** Centre-to-centre distance, rounded to whole km (0 when correct). */
  distanceKm: number;
  /** Direction from the guess toward the target, or 'correct'. */
  direction: CompassDirection | 'correct';
  /** 0–100, rounded down; 100 when correct. */
  proximity: number;
}

export interface WorldleState {
  puzzleDate: string;   // 'YYYY-MM-DD' (UTC)
  targetIso: string;    // the answer (never sent to the client until over)
  guesses: WorldleGuess[];
  isComplete: boolean;
  isWin: boolean;
  /**
   * Higher is better: 6 for a first-guess solve down to 1 for a sixth-guess
   * solve, 0 for a loss. Display uses guesses used (e.g. "3/6"), not this.
   */
  score: number;
}

export interface GuessOutcome {
  ok: boolean;
  error?: string;
  guess?: WorldleGuess;
}

const MS_PER_DAY = 86_400_000;

/** Deterministic string hash (djb2 + bit-mixing), same as the other games. */
function hashString(str: string): number {
  let hash = 5381;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) + hash + str.charCodeAt(i)) & 0x7fffffff;
  }
  hash = ((hash >>> 16) ^ hash) * 0x45d9f3b;
  hash = ((hash >>> 16) ^ hash) * 0x45d9f3b;
  return ((hash >>> 16) ^ hash) >>> 0;
}

/** mulberry32: small seeded PRNG returning floats in [0, 1). */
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

/** Fisher–Yates shuffle of a copy of `items`, seeded. */
function seededShuffle<T>(items: T[], seed: number): T[] {
  const out = [...items];
  const rand = mulberry32(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** Whole UTC days between the puzzle epoch and `date` (negative before it). */
function dayIndex(date: Date): number {
  const midnight = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  return Math.floor((midnight - PUZZLE_EPOCH_UTC) / MS_PER_DAY);
}

/** Score for a win on guess `n` (1-based): 6 down to 1. */
export function scoreForGuessNumber(n: number): number {
  if (n < 1 || n > MAX_GUESSES) return 0;
  return MAX_GUESSES + 1 - n;
}

/**
 * Worldle: guess the country from its silhouette in 6 tries. Each wrong guess
 * reports the distance between country centres, an arrow toward the target,
 * and a proximity percentage.
 *
 * Daily answers come from a seeded shuffle of the answer pool, one cycle per
 * pool length, so no country repeats until every country has appeared.
 * Changing the answer pool reshuffles the schedule from that day on.
 */
export class WorldleGame {
  private cycleCache: Map<number, string[]> = new Map();

  constructor(private countries: WorldleCountries) {}

  /** The shuffled answer order for cycle `k`, never starting with the previous cycle's last answer. */
  private cycle(k: number): string[] {
    const cached = this.cycleCache.get(k);
    if (cached) return cached;
    const pool = this.countries.answerPool;
    const order = seededShuffle(pool, hashString('worldle:cycle:' + k));
    if (order.length > 1) {
      const prevLast = seededShuffle(pool, hashString('worldle:cycle:' + (k - 1)))[order.length - 1];
      if (order[0] === prevLast) [order[0], order[1]] = [order[1]!, order[0]!];
    }
    this.cycleCache.set(k, order);
    return order;
  }

  /** The answer ISO code for a given UTC date (deterministic). */
  targetForDate(date: Date): string {
    const n = this.countries.answerPool.length;
    const d = dayIndex(date);
    const k = Math.floor(d / n);
    const pos = ((d % n) + n) % n;
    return this.cycle(k)[pos]!;
  }

  newState(date: Date): WorldleState {
    return {
      puzzleDate: date.toISOString().split('T')[0]!,
      targetIso: this.targetForDate(date),
      guesses: [],
      isComplete: false,
      isWin: false,
      score: 0,
    };
  }

  /**
   * Apply a guess (mutates state). Unknown countries and repeat guesses are
   * rejected without using up a guess.
   */
  guess(state: WorldleState, input: string): GuessOutcome {
    if (state.isComplete) return { ok: false, error: 'Game is already over.' };
    const iso = this.countries.resolve(input);
    const guessed = iso ? this.countries.get(iso) : undefined;
    if (!iso || !guessed) return { ok: false, error: `"${(input || '').trim()}" is not a country in the list.` };
    if (state.guesses.some(g => g.iso === iso)) return { ok: false, error: `You already guessed ${guessed.name}.` };

    const target = this.countries.get(state.targetIso);
    if (!target) return { ok: false, error: 'Puzzle data is missing the target country.' };

    let g: WorldleGuess;
    if (iso === state.targetIso) {
      g = { iso, name: guessed.name, distanceKm: 0, direction: 'correct', proximity: 100 };
    } else {
      const km = haversineKm(guessed, target);
      g = {
        iso,
        name: guessed.name,
        distanceKm: Math.round(km),
        direction: compassDirection(guessed, target),
        // A wrong guess never shows 100%, even for very close centres.
        proximity: Math.min(99, proximityPercent(km)),
      };
    }
    state.guesses.push(g);

    if (g.direction === 'correct') {
      state.isComplete = true;
      state.isWin = true;
      state.score = scoreForGuessNumber(state.guesses.length);
    } else if (state.guesses.length >= MAX_GUESSES) {
      state.isComplete = true;
      state.isWin = false;
      state.score = 0;
    }
    return { ok: true, guess: g };
  }
}

export function guessesRemaining(state: WorldleState): number {
  return MAX_GUESSES - state.guesses.length;
}

/** Arrow emoji for a guess ('🎉' when correct). */
export function guessArrow(g: WorldleGuess): string {
  return g.direction === 'correct' ? '🎉' : arrowFor(g.direction);
}

/**
 * Spoiler-free share text, e.g.
 *   Worldle #67 3/6
 *   🟩🟩🟩🟨⬛↗️
 *   🟩🟩🟩🟩🟨⬆️
 *   🟩🟩🟩🟩🟩🎉
 */
export function shareText(state: WorldleState, puzzleNo: number): string {
  const score = state.isWin ? `${state.guesses.length}/${MAX_GUESSES}` : `X/${MAX_GUESSES}`;
  return [`Worldle #${puzzleNo} ${score}`, shareGrid(state)].join('\n');
}

/** Just the grid rows of the share text, one per guess (no header line). */
export function shareGrid(state: WorldleState): string {
  return state.guesses.map(g => proximitySquares(g.proximity) + guessArrow(g)).join('\n');
}

/**
 * Body of a completion post in Discord, worded like the other games' posts:
 *   **denis** solved today's Worldle in **5/6** guesses!
 *   🟩🟩⬛⬛⬛↘️
 *   ...
 * A loss: "**denis** — ❌ DNF" + "Didn't solve today's Worldle".
 * Never names the country.
 */
export function resultMessage(username: string, state: WorldleState): string {
  const used = `${state.guesses.length}/${MAX_GUESSES}`;
  const summary = state.isWin
    ? `**${username}** solved today's Worldle in **${used}** guesses!`
    : `**${username}** — ❌ DNF\nDidn't solve today's Worldle`;
  return `${summary}\n${shareGrid(state)}`;
}
