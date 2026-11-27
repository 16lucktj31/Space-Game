import { describe, expect, it } from 'vitest';
import {
  DIRS, add, directionTo, distance, eq, hexCorners, hexToPixel, hexesInRange, inRadius, key, keyOf, line,
  neighbor, neighbors, parseKey, pixelToHex, ring, round, sub,
} from '../src/core/hex';

const O = { q: 0, r: 0 };

describe('hex keys', () => {
  it('round-trips through key/parseKey, including negatives', () => {
    for (const h of [O, { q: 3, r: -7 }, { q: -12, r: 5 }, { q: -1, r: -1 }]) {
      expect(parseKey(key(h))).toEqual(h);
      expect(keyOf(h.q, h.r)).toBe(key(h));
    }
    expect(key({ q: 2, r: -3 })).toBe('2,-3');
  });
});

describe('hex arithmetic', () => {
  it('adds, subtracts and compares', () => {
    expect(add({ q: 1, r: 2 }, { q: -3, r: 4 })).toEqual({ q: -2, r: 6 });
    expect(sub({ q: 1, r: 2 }, { q: -3, r: 4 })).toEqual({ q: 4, r: -2 });
    expect(eq({ q: 1, r: 2 }, { q: 1, r: 2 })).toBe(true);
    expect(eq({ q: 1, r: 2 }, { q: 2, r: 1 })).toBe(false);
  });

  it('has six distinct neighbours, each at distance 1', () => {
    const h = { q: 4, r: -2 };
    const ns = neighbors(h);
    expect(ns).toHaveLength(6);
    expect(new Set(ns.map(key)).size).toBe(6);
    for (const n of ns) expect(distance(h, n)).toBe(1);
  });

  it('neighbor() wraps the direction index', () => {
    expect(neighbor(O, 0)).toEqual({ q: 1, r: 0 });
    expect(neighbor(O, 6)).toEqual(neighbor(O, 0));
    expect(neighbor(O, -1)).toEqual(neighbor(O, 5));
    // opposite directions cancel out
    for (let d = 0; d < 6; d++) expect(neighbor(neighbor(O, d), d + 3)).toEqual(O);
  });
});

describe('distance', () => {
  it('matches known values', () => {
    expect(distance(O, O)).toBe(0);
    expect(distance(O, { q: 3, r: 0 })).toBe(3);
    expect(distance(O, { q: 0, r: -4 })).toBe(4);
    expect(distance(O, { q: 2, r: 2 })).toBe(4);
    expect(distance(O, { q: 3, r: -3 })).toBe(3);
    expect(distance({ q: -2, r: 5 }, { q: 4, r: -1 })).toBe(6);
  });

  it('is symmetric and obeys the triangle inequality', () => {
    const pts = hexesInRange(O, 3);
    for (const a of pts) {
      for (const b of pts) {
        expect(distance(a, b)).toBe(distance(b, a));
        expect(distance(a, b)).toBeLessThanOrEqual(distance(a, O) + distance(O, b));
      }
    }
  });
});

describe('ranges and rings', () => {
  it('hexesInRange has 3n(n+1)+1 unique hexes, all within range', () => {
    for (const n of [0, 1, 2, 5, 9]) {
      const c = { q: 2, r: -1 };
      const hs = hexesInRange(c, n);
      expect(hs).toHaveLength(3 * n * (n + 1) + 1);
      expect(new Set(hs.map(key)).size).toBe(hs.length);
      for (const h of hs) expect(distance(c, h)).toBeLessThanOrEqual(n);
    }
  });

  it('ring has 6n unique hexes exactly n away, each touching the next', () => {
    const c = { q: -3, r: 4 };
    expect(ring(c, 0)).toEqual([c]);
    for (const n of [1, 2, 4]) {
      const r = ring(c, n);
      expect(r).toHaveLength(6 * n);
      expect(new Set(r.map(key)).size).toBe(6 * n);
      for (const h of r) expect(distance(c, h)).toBe(n);
      for (let i = 0; i < r.length; i++) expect(distance(r[i], r[(i + 1) % r.length])).toBe(1);
    }
  });

  it('rings 0..n together make up hexesInRange', () => {
    const all = new Set(hexesInRange(O, 4).map(key));
    const fromRings = new Set([0, 1, 2, 3, 4].flatMap((n) => ring(O, n).map(key)));
    expect(fromRings).toEqual(all);
  });

  it('inRadius', () => {
    expect(inRadius({ q: 9, r: 0 }, 9)).toBe(true);
    expect(inRadius({ q: 5, r: 5 }, 9)).toBe(false);
    expect(inRadius({ q: 5, r: -5 }, 5)).toBe(true);
  });
});

describe('line', () => {
  it('is a single hex when a == b', () => {
    expect(line({ q: 2, r: 2 }, { q: 2, r: 2 })).toEqual([{ q: 2, r: 2 }]);
  });

  it('runs from a to b in distance+1 connected steps', () => {
    const cases: [typeof O, typeof O][] = [
      [O, { q: 5, r: 0 }], [O, { q: 3, r: -7 }], [{ q: -4, r: 1 }, { q: 2, r: 3 }], [{ q: 1, r: 1 }, { q: -1, r: -1 }],
    ];
    for (const [a, b] of cases) {
      const l = line(a, b);
      expect(l).toHaveLength(distance(a, b) + 1);
      expect(l[0]).toEqual(a);
      expect(l[l.length - 1]).toEqual(b);
      for (let i = 1; i < l.length; i++) expect(distance(l[i - 1], l[i])).toBe(1);
    }
  });

  it('follows an axis exactly', () => {
    expect(line(O, { q: 0, r: 3 })).toEqual([O, { q: 0, r: 1 }, { q: 0, r: 2 }, { q: 0, r: 3 }]);
  });
});

describe('pixels', () => {
  it('round() snaps fractional coordinates to the nearest hex', () => {
    expect(round(0.1, -0.2)).toEqual(O);
    expect(round(2.9, -1.1)).toEqual({ q: 3, r: -1 });
    expect(Object.is(round(-0.1, 0.05).q, -0)).toBe(false);
  });

  it('hexToPixel → pixelToHex round-trips for several sizes', () => {
    for (const size of [1, 17.5, 40]) {
      for (const h of hexesInRange(O, 6)) {
        const p = hexToPixel(h, size);
        expect(pixelToHex(p.x, p.y, size)).toEqual(h);
      }
    }
  });

  it('points near a hex centre still map to that hex', () => {
    const h = { q: 3, r: -2 };
    const p = hexToPixel(h, 30);
    for (const [dx, dy] of [[10, 0], [-10, 5], [0, -12], [7, 7]]) expect(pixelToHex(p.x + dx, p.y + dy, 30)).toEqual(h);
  });

  it('neighbouring centres are sqrt(3)·size apart (pointy-top)', () => {
    const a = hexToPixel(O, 10);
    for (const d of DIRS) {
      const b = hexToPixel(d, 10);
      expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeCloseTo(10 * Math.sqrt(3), 6);
    }
    // east neighbour is straight to the right
    expect(hexToPixel({ q: 1, r: 0 }, 10).y).toBeCloseTo(0, 6);
  });

  it('hexCorners gives six points on the circumcircle', () => {
    const cs = hexCorners(5, 7, 20);
    expect(cs).toHaveLength(6);
    for (const c of cs) expect(Math.hypot(c.x - 5, c.y - 7)).toBeCloseTo(20, 6);
  });
});

describe('directionTo', () => {
  it('returns the matching DIRS index for each neighbour', () => {
    const h = { q: 2, r: -5 };
    for (let d = 0; d < 6; d++) expect(directionTo(h, neighbor(h, d))).toBe(d);
  });

  it('works at long range along an axis', () => {
    for (let d = 0; d < 6; d++) expect(directionTo(O, { q: DIRS[d].q * 7, r: DIRS[d].r * 7 })).toBe(d);
  });

  it('picks the closest direction for off-axis targets', () => {
    expect(directionTo(O, { q: 5, r: -1 })).toBe(0); // mostly east
    expect(directionTo(O, { q: -5, r: 1 })).toBe(3); // mostly west
    expect(directionTo(O, { q: 1, r: 4 })).toBe(1);  // mostly south-east
  });
});
