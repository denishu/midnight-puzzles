/**
 * Geographic feedback for Worldle: distance, direction arrow, proximity.
 *
 * Coordinates are country centre points from data/geography/countries.json.
 */

export interface LatLng {
  lat: number;
  lng: number;
}

/** Mean Earth radius in km. */
const EARTH_RADIUS_KM = 6371;

/** Worldle's "opposite side of the planet" distance: 0% proximity at or beyond this. */
export const MAX_DISTANCE_KM = 20_000;

const RAD = Math.PI / 180;

/** Great-circle distance in km (haversine). */
export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = (b.lat - a.lat) * RAD;
  const dLng = (b.lng - a.lng) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** The 8 compass directions, clockwise from north. */
export const DIRECTIONS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
export type CompassDirection = typeof DIRECTIONS[number];

const ARROWS: Record<CompassDirection, string> = {
  N: '⬆️', NE: '↗️', E: '➡️', SE: '↘️', S: '⬇️', SW: '↙️', W: '⬅️', NW: '↖️',
};

/** Emoji arrow for a direction. */
export function arrowFor(direction: CompassDirection): string {
  return ARROWS[direction];
}

/**
 * Rhumb-line bearing from `from` to `to`, in degrees clockwise from north
 * (0–360). A rhumb line keeps a constant compass heading, so it never routes
 * over a pole; it does take the short way across the antimeridian.
 */
export function rhumbBearing(from: LatLng, to: LatLng): number {
  let dLng = (to.lng - from.lng) * RAD;
  if (dLng > Math.PI) dLng -= 2 * Math.PI;
  if (dLng < -Math.PI) dLng += 2 * Math.PI;
  const dPsi = Math.log(Math.tan(Math.PI / 4 + (to.lat * RAD) / 2) / Math.tan(Math.PI / 4 + (from.lat * RAD) / 2));
  const deg = Math.atan2(dLng, dPsi) / RAD;
  return (deg + 360) % 360;
}

/** Direction from `from` toward `to`, snapped to the nearest of 8. */
export function compassDirection(from: LatLng, to: LatLng): CompassDirection {
  const idx = Math.round(rhumbBearing(from, to) / 45) % 8;
  return DIRECTIONS[idx]!;
}

/** Proximity percent: 100 at 0 km, 0 at {@link MAX_DISTANCE_KM} or more. Rounded down. */
export function proximityPercent(distanceKm: number): number {
  return Math.floor((Math.max(0, MAX_DISTANCE_KM - distanceKm) / MAX_DISTANCE_KM) * 100);
}

/**
 * Worldle's 5-square proximity bar. The percent is rounded down to the nearest
 * 10, then 🟩 = 20% and 🟨 = 10%, padded with ⬛. 72% -> 🟩🟩🟩🟨⬛.
 */
export function proximitySquares(percent: number): string {
  const tens = Math.floor(Math.max(0, Math.min(100, percent)) / 10);
  const green = Math.floor(tens / 2);
  const yellow = tens % 2;
  return '🟩'.repeat(green) + '🟨'.repeat(yellow) + '⬛'.repeat(5 - green - yellow);
}

/** Kilometres to miles. */
export function kmToMiles(km: number): number {
  return km * 0.621371;
}
