/**
 * Semantle map geometry (Pimantle-style galaxy).
 *
 * Every word has a fixed angle from data/dictionaries/semantle-angles.bin
 * (built by scripts/semantle/build-angles.ts). Its distance from the centre is
 * its rank against today's answer on a log scale, and the angle is twisted a
 * little with distance so the arms spiral. The answer (rank 0) sits at the centre.
 *
 * Coordinates are in the unit disc with screen orientation: x to the right,
 * y downward, so a client can draw them directly on a canvas.
 */

/** Radians of spiral from the centre to the edge. Must match the build script's default. */
export const MAP_TWIST = 0.8;

/** Scale for Int16 coordinates in the binary /game/map payload. */
export const MAP_INT16_SCALE = 32767;

/** Decode a stored Uint16 angle into radians. */
export function decodeAngle(stored: number): number {
  return (stored / 65535) * 2 * Math.PI;
}

/**
 * Position of a word on the map.
 * @param rank  0 for the answer, 1 for its nearest word, ... up to vocabSize - 1.
 * @param angle the word's fixed angle in radians.
 * @param vocabSize number of words in the vocabulary.
 */
export function mapPosition(rank: number, angle: number, vocabSize: number): { x: number; y: number } {
  const d = Math.log(1 + rank) / Math.log(1 + vocabSize);
  const a = angle + MAP_TWIST * d;
  return { x: d * Math.cos(a), y: -d * Math.sin(a) };
}
