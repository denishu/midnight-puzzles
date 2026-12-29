import { decodeAngle, mapPosition, MAP_TWIST } from '../../../games/semantle/semantleMap';

const N = 120000;
const dist = (p: { x: number; y: number }) => Math.hypot(p.x, p.y);

describe('semantleMap', () => {
  describe('decodeAngle', () => {
    it('maps the Uint16 range onto 0..2π', () => {
      expect(decodeAngle(0)).toBe(0);
      expect(decodeAngle(65535)).toBeCloseTo(2 * Math.PI, 10);
      expect(decodeAngle(65535 / 2)).toBeCloseTo(Math.PI, 10);
    });
  });

  describe('mapPosition', () => {
    it('puts the answer (rank 0) at the centre', () => {
      const p = mapPosition(0, 1.234, N);
      expect(dist(p)).toBe(0);
    });

    it('puts the last-ranked word on the edge of the unit disc', () => {
      expect(dist(mapPosition(N, 0, N))).toBeCloseTo(1, 10);
    });

    it('uses a log scale for distance', () => {
      // rank 10 sits at log(11)/log(N+1) of the radius.
      expect(dist(mapPosition(10, 0, N))).toBeCloseTo(Math.log(11) / Math.log(N + 1), 10);
    });

    it('moves monotonically outward with rank', () => {
      let prev = -1;
      for (const r of [1, 2, 10, 100, 1000, 10000, 100000]) {
        const d = dist(mapPosition(r, 0.5, N));
        expect(d).toBeGreaterThan(prev);
        prev = d;
      }
    });

    it('twists the angle with distance and uses screen orientation (y down)', () => {
      const p = mapPosition(N, 0, N); // full distance: angle = 0 + MAP_TWIST
      expect(p.x).toBeCloseTo(Math.cos(MAP_TWIST), 10);
      expect(p.y).toBeCloseTo(-Math.sin(MAP_TWIST), 10);
    });

    it('keeps the distance independent of the angle', () => {
      const a = dist(mapPosition(500, 0, N));
      const b = dist(mapPosition(500, 4, N));
      expect(a).toBeCloseTo(b, 10);
    });
  });
});
