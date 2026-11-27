/** Axial hex-grid maths (pointy-top hexes). Pure functions, shared by the galaxy map and tactical battles. */
import type { Hex, HexKey } from './types';

export const key = (h: Hex): HexKey => `${h.q},${h.r}`;
export const keyOf = (q: number, r: number): HexKey => `${q},${r}`;
export function parseKey(k: HexKey): Hex {
  const i = k.indexOf(',');
  return { q: Number(k.slice(0, i)), r: Number(k.slice(i + 1)) };
}

/** The six neighbour directions, clockwise starting East. Index = "facing" in tactical combat. */
export const DIRS: readonly Hex[] = [
  { q: 1, r: 0 },   // 0 E
  { q: 0, r: 1 },   // 1 SE
  { q: -1, r: 1 },  // 2 SW
  { q: -1, r: 0 },  // 3 W
  { q: 0, r: -1 },  // 4 NW
  { q: 1, r: -1 },  // 5 NE
];

export const add = (a: Hex, b: Hex): Hex => ({ q: a.q + b.q, r: a.r + b.r });
export const sub = (a: Hex, b: Hex): Hex => ({ q: a.q - b.q, r: a.r - b.r });
export const eq = (a: Hex, b: Hex): boolean => a.q === b.q && a.r === b.r;
export const neighbor = (h: Hex, dir: number): Hex => add(h, DIRS[((dir % 6) + 6) % 6]);
export const neighbors = (h: Hex): Hex[] => DIRS.map((d) => add(h, d));

export function distance(a: Hex, b: Hex): number {
  const dq = a.q - b.q;
  const dr = a.r - b.r;
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
}

/** All hexes within `range` of centre (inclusive, includes centre). */
export function hexesInRange(center: Hex, range: number): Hex[] {
  const out: Hex[] = [];
  for (let dq = -range; dq <= range; dq++) {
    for (let dr = Math.max(-range, -dq - range); dr <= Math.min(range, -dq + range); dr++) {
      out.push({ q: center.q + dq, r: center.r + dr });
    }
  }
  return out;
}

/** Hexes exactly `radius` away from centre. */
export function ring(center: Hex, radius: number): Hex[] {
  if (radius === 0) return [{ ...center }];
  const out: Hex[] = [];
  let h = add(center, { q: DIRS[4].q * radius, r: DIRS[4].r * radius });
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < radius; j++) {
      out.push(h);
      h = neighbor(h, i);
    }
  }
  return out;
}

export function round(fq: number, fr: number): Hex {
  const fs = -fq - fr;
  let q = Math.round(fq);
  let r = Math.round(fr);
  const s = Math.round(fs);
  const dq = Math.abs(q - fq);
  const dr = Math.abs(r - fr);
  const ds = Math.abs(s - fs);
  if (dq > dr && dq > ds) q = -r - s;
  else if (dr > ds) r = -q - s;
  return { q: q + 0, r: r + 0 };
}

/** Straight line of hexes from a to b inclusive. */
export function line(a: Hex, b: Hex): Hex[] {
  const n = distance(a, b);
  const out: Hex[] = [];
  for (let i = 0; i <= n; i++) {
    const t = n === 0 ? 0 : i / n;
    out.push(round(a.q + (b.q - a.q) * t + 1e-6, a.r + (b.r - a.r) * t + 1e-6));
  }
  return out;
}

const SQRT3 = Math.sqrt(3);

/** Centre of a hex in pixels for pointy-top layout with circumradius `size`. */
export function hexToPixel(h: Hex, size: number): { x: number; y: number } {
  return { x: size * (SQRT3 * h.q + (SQRT3 / 2) * h.r), y: size * 1.5 * h.r };
}

export function pixelToHex(x: number, y: number, size: number): Hex {
  const fq = ((SQRT3 / 3) * x - (1 / 3) * y) / size;
  const fr = ((2 / 3) * y) / size;
  return round(fq, fr);
}

/** Corner points of a pointy-top hex, for drawing. */
export function hexCorners(cx: number, cy: number, size: number): { x: number; y: number }[] {
  const out = [];
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 180) * (60 * i - 30);
    out.push({ x: cx + size * Math.cos(a), y: cy + size * Math.sin(a) });
  }
  return out;
}

/**
 * Which of the 6 directions (index into DIRS) points most closely from `from` toward `to`.
 * Used for ship facing and for working out front / flank / rear arcs.
 */
export function directionTo(from: Hex, to: Hex): number {
  const a = hexToPixel(from, 1);
  const b = hexToPixel(to, 1);
  const ang = Math.atan2(b.y - a.y, b.x - a.x); // 0 = east, clockwise positive (screen coords)
  const sector = Math.round(ang / (Math.PI / 3));
  return ((sector % 6) + 6) % 6;
}

/** True if the hex lies inside a hexagon-shaped map of the given radius centred on 0,0. */
export const inRadius = (h: Hex, radius: number): boolean => distance(h, { q: 0, r: 0 }) <= radius;
