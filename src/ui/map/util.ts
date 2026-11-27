/** Small helpers shared by the galaxy-map files. */

/** Circumradius of a galaxy hex in world units. */
export const HEX = 40;
export const TAU = Math.PI * 2;
export const SQRT3 = Math.sqrt(3);

/** Deterministic PRNG (mulberry32). */
export function mulberry(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Integer hash of a hex coordinate plus a salt. */
export function hashHex(q: number, r: number, salt: number): number {
  let h = (Math.imul(q | 0, 374761393) + Math.imul(r | 0, 668265263) + Math.imul(salt | 0, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

export function hashText(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const rgbCache = new Map<string, [number, number, number]>();

/** '#rrggbb' / '#rgb' → [r, g, b]. Unknown formats fall back to a soft blue. */
export function rgbOf(color: string): [number, number, number] {
  let c = rgbCache.get(color);
  if (c) return c;
  c = [120, 190, 255];
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (m) {
    const s = m[1].length === 3 ? m[1].split('').map((x) => x + x).join('') : m[1];
    c = [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
  }
  rgbCache.set(color, c);
  return c;
}

export function rgba(color: string, alpha: number): string {
  const [r, g, b] = rgbOf(color);
  return `rgba(${r},${g},${b},${alpha})`;
}

/** Blend two colours (t = 0 → a, 1 → b). */
export function mix(a: string, b: string, t: number, alpha = 1): string {
  const ca = rgbOf(a);
  const cb = rgbOf(b);
  const f = (i: number) => Math.round(ca[i] + (cb[i] - ca[i]) * t);
  return `rgba(${f(0)},${f(1)},${f(2)},${alpha})`;
}

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
export const easeInOut = (t: number): number => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

export function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(w));
  c.height = Math.max(1, Math.ceil(h));
  return c;
}

/** World-space centre of a hex. */
export function hexCentre(q: number, r: number): { x: number; y: number } {
  return { x: HEX * (SQRT3 * q + (SQRT3 / 2) * r), y: HEX * 1.5 * r };
}

/** Unit corner offsets of a pointy-top hex (same order as hex.hexCorners). */
export const CORNERS: { x: number; y: number }[] = Array.from({ length: 6 }, (_, i) => {
  const a = (Math.PI / 180) * (60 * i - 30);
  return { x: Math.cos(a), y: Math.sin(a) };
});

export function hexPath(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number): void {
  ctx.moveTo(cx + CORNERS[0].x * size, cy + CORNERS[0].y * size);
  for (let i = 1; i < 6; i++) ctx.lineTo(cx + CORNERS[i].x * size, cy + CORNERS[i].y * size);
  ctx.closePath();
}
