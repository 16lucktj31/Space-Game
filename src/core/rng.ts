/**
 * Seeded random numbers. The cursor lives on the object passed in (`rngState`), so GameState
 * (and battle states) stay deterministic and saveable. NEVER use Math.random() in src/core.
 */
export interface RngHolder { rngState: number }

/** Turn any seed text into a 32-bit starting state. */
export function hashSeed(seed: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) || 1;
}

/** mulberry32 — returns a float in [0, 1) and advances the holder's state. */
export function rand(holder: RngHolder): number {
  holder.rngState = (holder.rngState + 0x6d2b79f5) >>> 0;
  let t = holder.rngState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** Integer in [min, max] inclusive. */
export const randInt = (h: RngHolder, min: number, max: number): number =>
  min + Math.floor(rand(h) * (max - min + 1));

/** True with probability p (0..1). */
export const chance = (h: RngHolder, p: number): boolean => rand(h) < p;

export function pick<T>(h: RngHolder, items: readonly T[]): T {
  return items[Math.floor(rand(h) * items.length)];
}

export function shuffle<T>(h: RngHolder, items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(rand(h) * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

/** A random, human-friendly seed for new games (UI only — uses Math.random on purpose). */
export function randomSeedText(): string {
  const words = ['ORION', 'VEGA', 'LYRA', 'DRACO', 'CYGNUS', 'HYDRA', 'PERSEUS', 'ANTARES', 'RIGEL', 'SIRIUS', 'ALTAIR', 'CORVUS'];
  return `${words[Math.floor(Math.random() * words.length)]}-${Math.floor(1000 + Math.random() * 9000)}`;
}
