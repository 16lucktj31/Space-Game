/** Procedural art for the battle map: ship silhouettes (cached sprites), terrain and the starfield backdrop. */
import type { BattleTerrain } from '../../core/combat';
import type { HullId, Terrain } from '../../core/types';
import { CORNERS, HEX, hashHex, makeCanvas, mix, mulberry, rgba, TAU } from './util';

// ───────────────────────────── ships ─────────────────────────────

/** Half-extent of each hull's sprite as a fraction of the hex radius — bigger class, bigger ship. */
export const SHIP_SCALE: Record<HullId, number> = {
  scout: 0.46, frigate: 0.54, destroyer: 0.62, cruiser: 0.7, carrier: 0.78, dreadnought: 0.88, outpost: 0.5, platform: 0.72,
};
export const shipRadius = (hull: HullId): number => HEX * (SHIP_SCALE[hull] ?? 0.5);

type Pt = [number, number];
interface Shape {
  /** upper half outline from nose (+x) to tail (−x); mirrored for the lower half */
  half: Pt[];
  cockpit: [number, number, number, number]; // x, y, rx, ry
  engines: [number, number, number][];       // x, |y|, radius (mirrored when y > 0)
  lines: Pt[][];                              // panel lines, upper half (mirrored)
  guns: Pt[];                                 // hard-point dots, upper half (mirrored)
}

const SHAPES: Record<HullId, Shape> = {
  scout: {
    half: [[1, 0], [0.35, 0.17], [-0.1, 0.22], [-0.55, 0.66], [-0.86, 0.66], [-0.6, 0.22], [-0.8, 0.13], [-0.8, 0]],
    cockpit: [0.38, 0, 0.2, 0.07], engines: [[-0.8, 0, 0.13]], lines: [[[-0.1, 0.22], [-0.6, 0.22]]], guns: [[0.1, 0.14]],
  },
  frigate: {
    half: [[1, 0], [0.62, 0.15], [0.3, 0.32], [-0.1, 0.32], [-0.3, 0.66], [-0.8, 0.66], [-0.8, 0.42], [-0.6, 0.32], [-0.9, 0.22], [-0.9, 0]],
    cockpit: [0.5, 0, 0.18, 0.08], engines: [[-0.9, 0.1, 0.11], [-0.8, 0.54, 0.09]],
    lines: [[[0.3, 0.32], [0.1, 0], [0.3, 0]], [[-0.3, 0.66], [-0.3, 0.4]]], guns: [[0.2, 0.22], [-0.45, 0.56]],
  },
  destroyer: {
    half: [[1, 0], [0.78, 0.11], [0.5, 0.15], [0.36, 0.38], [-0.05, 0.38], [-0.2, 0.72], [-0.72, 0.76], [-0.6, 0.38], [-0.95, 0.3], [-0.95, 0]],
    cockpit: [0.6, 0, 0.2, 0.07], engines: [[-0.95, 0.14, 0.12], [-0.7, 0.62, 0.08]],
    lines: [[[0.36, 0.38], [0.2, 0.1], [-0.6, 0.1]], [[-0.05, 0.38], [-0.6, 0.38]]], guns: [[0.3, 0.26], [-0.2, 0.26], [-0.45, 0.62]],
  },
  cruiser: {
    half: [[0.6, 0], [0.96, 0.1], [1, 0.24], [0.56, 0.42], [0.25, 0.42], [0.1, 0.6], [-0.5, 0.64], [-0.6, 0.82], [-0.9, 0.82], [-0.85, 0.42], [-1, 0.34], [-1, 0]],
    cockpit: [0.3, 0, 0.2, 0.09], engines: [[-1, 0.17, 0.13], [-0.88, 0.66, 0.1]],
    lines: [[[0.56, 0.42], [0.5, 0.14], [-0.85, 0.14]], [[0.1, 0.6], [0.0, 0.3], [-0.85, 0.3]]], guns: [[0.75, 0.2], [0.2, 0.3], [-0.3, 0.48], [-0.7, 0.7]],
  },
  carrier: {
    half: [[1, 0], [0.93, 0.3], [0.5, 0.38], [0.45, 0.6], [-0.7, 0.6], [-0.75, 0.42], [-1, 0.38], [-1, 0]],
    cockpit: [-0.45, 0.47, 0.12, 0.06], engines: [[-1, 0.2, 0.13], [-1, 0, 0.11]],
    lines: [[[0.93, 0.16], [-0.9, 0.16]], [[0.45, 0.6], [0.45, 0.4], [-0.7, 0.4]], [[0.1, 0.4], [0.1, 0.6]], [[-0.3, 0.4], [-0.3, 0.6]]],
    guns: [[0.6, 0.28], [-0.1, 0.5]],
  },
  dreadnought: {
    half: [[1, 0], [0.86, 0.16], [0.5, 0.26], [0.4, 0.5], [0.0, 0.62], [-0.3, 0.88], [-0.76, 0.88], [-0.7, 0.58], [-0.95, 0.48], [-1, 0]],
    cockpit: [0.55, 0, 0.22, 0.08], engines: [[-1, 0.1, 0.13], [-0.97, 0.34, 0.12], [-0.76, 0.74, 0.1]],
    lines: [[[0.5, 0.26], [0.3, 0.12], [-0.95, 0.12]], [[0.4, 0.5], [0.2, 0.3], [-0.8, 0.3]], [[0.0, 0.62], [-0.2, 0.46], [-0.7, 0.46]]],
    guns: [[0.66, 0.16], [0.3, 0.38], [-0.1, 0.5], [-0.5, 0.74], [-0.5, 0.2]],
  },
  outpost: {
    half: [[0.8, 0], [0.6, 0.36], [0.1, 0.52], [-0.6, 0.46], [-0.82, 0.26], [-0.82, 0]],
    cockpit: [0.45, 0, 0.14, 0.12], engines: [[-0.82, 0, 0.14]], lines: [[[0.1, 0.52], [0.1, 0]], [[-0.4, 0.48], [-0.4, 0]]], guns: [],
  },
  platform: {
    half: [[0.95, 0], [0.95, 0.12], [0.62, 0.16], [0.52, 0.52], [0.16, 0.62], [0.12, 0.95], [-0.12, 0.95], [-0.16, 0.62], [-0.52, 0.52], [-0.62, 0.16], [-0.9, 0.12], [-0.9, 0]],
    cockpit: [0, 0, 0.2, 0.2], engines: [],
    lines: [[[0.42, 0], [0.3, 0.3], [0, 0.42], [-0.3, 0.3], [-0.42, 0]]], guns: [[0.78, 0], [0, 0.8], [-0.74, 0]],
  },
};

function tracePath(g: CanvasRenderingContext2D, half: Pt[], s: number): void {
  g.beginPath();
  g.moveTo(half[0][0] * s, half[0][1] * s);
  for (let i = 1; i < half.length; i++) g.lineTo(half[i][0] * s, half[i][1] * s);
  for (let i = half.length - 1; i >= 0; i--) if (half[i][1] !== 0) g.lineTo(half[i][0] * s, -half[i][1] * s);
  g.closePath();
}

const SPRITE_PX = 96; // half-size of the sprite canvas
const spriteCache = new Map<string, HTMLCanvasElement>();

/** A top-down ship of this hull class pointing east, tinted in `color`. Cached. `wreck` = burnt-out version. */
export function shipSprite(hull: HullId, color: string, wreck = false): HTMLCanvasElement {
  const k = `${hull}|${color}|${wreck ? 1 : 0}`;
  let c = spriteCache.get(k);
  if (c) return c;
  c = makeCanvas(SPRITE_PX * 2, SPRITE_PX * 2);
  const g = c.getContext('2d')!;
  const shape = SHAPES[hull] ?? SHAPES.frigate;
  const s = SPRITE_PX * 0.86;
  g.translate(SPRITE_PX, SPRITE_PX);
  g.lineJoin = 'round';

  const base = wreck ? '#555b66' : color;
  // outer glow + body
  tracePath(g, shape.half, s);
  g.shadowColor = wreck ? 'rgba(0,0,0,0.6)' : rgba(color, 0.9);
  g.shadowBlur = wreck ? 4 : 12;
  const grad = g.createLinearGradient(0, -s * 0.9, 0, s * 0.9);
  grad.addColorStop(0, mix(base, '#070b14', 0.72));
  grad.addColorStop(0.5, mix(base, '#e8f2ff', wreck ? 0.05 : 0.3));
  grad.addColorStop(1, mix(base, '#070b14', 0.8));
  g.fillStyle = grad;
  g.fill();
  g.shadowBlur = 0;

  // nose-to-tail shading so the front reads as the front
  g.save();
  tracePath(g, shape.half, s);
  g.clip();
  const lg = g.createLinearGradient(-s, 0, s, 0);
  lg.addColorStop(0, 'rgba(0,0,0,0.45)');
  lg.addColorStop(0.55, 'rgba(0,0,0,0)');
  lg.addColorStop(1, 'rgba(255,255,255,0.22)');
  g.fillStyle = lg;
  g.fillRect(-s * 1.1, -s * 1.1, s * 2.2, s * 2.2);
  // panel lines
  g.strokeStyle = 'rgba(4,8,16,0.55)';
  g.lineWidth = 2;
  for (const sign of [1, -1]) {
    for (const line of shape.lines) {
      g.beginPath();
      line.forEach((p, i) => (i === 0 ? g.moveTo(p[0] * s, p[1] * s * sign) : g.lineTo(p[0] * s, p[1] * s * sign)));
      g.stroke();
    }
  }
  g.restore();

  // outline
  tracePath(g, shape.half, s);
  g.strokeStyle = wreck ? 'rgba(150,160,175,0.7)' : mix(color, '#ffffff', 0.45);
  g.lineWidth = 3;
  g.stroke();

  if (!wreck) {
    // hard points
    g.fillStyle = mix(color, '#ffffff', 0.7);
    for (const p of shape.guns) {
      for (const sign of p[1] === 0 ? [1] : [1, -1]) {
        g.beginPath(); g.arc(p[0] * s, p[1] * s * sign, 3.2, 0, TAU); g.fill();
      }
    }
    // cockpit / command dome
    const [cx, cy, rx, ry] = shape.cockpit;
    for (const sign of cy === 0 ? [1] : [1, -1]) {
      const cg = g.createRadialGradient(cx * s, cy * s * sign, 0, cx * s, cy * s * sign, rx * s);
      cg.addColorStop(0, '#ffffff');
      cg.addColorStop(0.5, '#9fe8ff');
      cg.addColorStop(1, 'rgba(60,150,220,0.7)');
      g.fillStyle = cg;
      g.beginPath(); g.ellipse(cx * s, cy * s * sign, rx * s, ry * s, 0, 0, TAU); g.fill();
    }
    // engines
    g.globalCompositeOperation = 'lighter';
    for (const e of shape.engines) {
      for (const sign of e[1] === 0 ? [1] : [1, -1]) {
        const ex = e[0] * s - 2;
        const ey = e[1] * s * sign;
        const er = e[2] * s * 1.7;
        const eg = g.createRadialGradient(ex, ey, 0, ex, ey, er);
        eg.addColorStop(0, 'rgba(255,255,255,0.95)');
        eg.addColorStop(0.35, 'rgba(140,220,255,0.7)');
        eg.addColorStop(1, 'rgba(60,140,255,0)');
        g.fillStyle = eg;
        g.beginPath(); g.ellipse(ex - er * 0.3, ey, er * 1.2, er * 0.7, 0, 0, TAU); g.fill();
      }
    }
    g.globalCompositeOperation = 'source-over';
    if (hull === 'platform') {
      // a barrel so the platform's facing is readable
      g.strokeStyle = mix(color, '#ffffff', 0.6);
      g.lineWidth = 5;
      g.beginPath(); g.moveTo(0.2 * s, 0); g.lineTo(0.98 * s, 0); g.stroke();
    }
  } else {
    // scorch marks and a break through the middle
    g.globalCompositeOperation = 'destination-out';
    const rnd = mulberry(hull.length * 977 + 13);
    for (let i = 0; i < 5; i++) {
      g.beginPath();
      g.arc((rnd() * 1.6 - 0.8) * s, (rnd() * 0.9 - 0.45) * s, (0.08 + rnd() * 0.14) * s, 0, TAU);
      g.fill();
    }
    g.lineWidth = 7;
    g.beginPath(); g.moveTo(0.1 * s, -s); g.lineTo(-0.05 * s, -0.1 * s); g.lineTo(0.12 * s, 0.2 * s); g.lineTo(-0.1 * s, s); g.stroke();
    g.globalCompositeOperation = 'source-over';
  }
  spriteCache.set(k, c);
  return c;
}

/** A small DOM canvas showing a ship (for rosters and lists). */
export function shipIcon(hull: HullId, color: string, px = 30, facingWest = false): HTMLCanvasElement {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const c = makeCanvas(px * dpr, px * dpr);
  c.style.width = `${px}px`;
  c.style.height = `${px}px`;
  c.className = 'bt-ship-icon';
  const g = c.getContext('2d')!;
  const scale = 0.62 + 0.38 * ((SHIP_SCALE[hull] ?? 0.5) - 0.46) / 0.42;
  g.translate(c.width / 2, c.height / 2);
  if (facingWest) g.scale(-1, 1);
  const d = c.width * scale;
  g.drawImage(shipSprite(hull, color), -d / 2, -d / 2, d, d);
  return c;
}

// ───────────────────────────── terrain ─────────────────────────────

const TERRAIN_FILL: Record<BattleTerrain, string | null> = {
  open: null, asteroid: 'rgba(170,140,100,0.10)', nebula: 'rgba(170,90,255,0.10)', debris: 'rgba(140,170,200,0.07)',
};

function rock(g: CanvasRenderingContext2D, x: number, y: number, r: number, rnd: () => number): void {
  const n = 7 + Math.floor(rnd() * 3);
  const rot = rnd() * TAU;
  g.beginPath();
  for (let i = 0; i < n; i++) {
    const a = rot + (i / n) * TAU;
    const rr = r * (0.72 + rnd() * 0.38);
    const px = x + Math.cos(a) * rr;
    const py = y + Math.sin(a) * rr;
    if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
  }
  g.closePath();
  const shade = 0.75 + rnd() * 0.35;
  const grad = g.createRadialGradient(x - r * 0.4, y - r * 0.45, r * 0.1, x, y, r * 1.1);
  grad.addColorStop(0, `rgba(${Math.round(190 * shade)},${Math.round(170 * shade)},${Math.round(140 * shade)},1)`);
  grad.addColorStop(0.6, `rgba(${Math.round(110 * shade)},${Math.round(95 * shade)},${Math.round(80 * shade)},1)`);
  grad.addColorStop(1, 'rgba(36,30,28,1)');
  g.fillStyle = grad;
  g.fill();
  g.strokeStyle = 'rgba(10,8,8,0.7)';
  g.lineWidth = 1;
  g.stroke();
  // a crater or two
  g.fillStyle = 'rgba(20,16,14,0.35)';
  for (let i = 0; i < 2; i++) {
    g.beginPath();
    g.arc(x + (rnd() - 0.5) * r * 0.9, y + (rnd() - 0.5) * r * 0.9, r * (0.1 + rnd() * 0.12), 0, TAU);
    g.fill();
  }
}

/** Draw one hex of battle terrain centred on (x, y) in world units. Deterministic per hex. */
export function drawTerrain(g: CanvasRenderingContext2D, t: BattleTerrain, q: number, r: number, x: number, y: number): void {
  const fill = TERRAIN_FILL[t];
  if (fill) {
    g.beginPath();
    g.moveTo(x + CORNERS[0].x * HEX, y + CORNERS[0].y * HEX);
    for (let i = 1; i < 6; i++) g.lineTo(x + CORNERS[i].x * HEX, y + CORNERS[i].y * HEX);
    g.closePath();
    g.fillStyle = fill;
    g.fill();
  }
  const rnd = mulberry(hashHex(q, r, 4242));
  if (t === 'asteroid') {
    const n = 4 + Math.floor(rnd() * 3);
    for (let i = 0; i < n; i++) {
      const a = rnd() * TAU;
      const d = i === 0 ? rnd() * 5 : 9 + rnd() * 16;
      rock(g, x + Math.cos(a) * d, y + Math.sin(a) * d, i === 0 ? 11 + rnd() * 5 : 3.5 + rnd() * 6, rnd);
    }
  } else if (t === 'nebula') {
    g.save();
    g.globalCompositeOperation = 'lighter';
    const tints = ['#b04cff', '#ff6fd8', '#6a7bff', '#3fd0e0'];
    for (let i = 0; i < 5; i++) {
      const a = rnd() * TAU;
      const d = rnd() * HEX * 0.55;
      const rr = HEX * (0.6 + rnd() * 0.6);
      const cx = x + Math.cos(a) * d;
      const cy = y + Math.sin(a) * d;
      const col = tints[Math.floor(rnd() * tints.length)];
      const grad = g.createRadialGradient(cx, cy, 0, cx, cy, rr);
      grad.addColorStop(0, rgba(col, 0.2));
      grad.addColorStop(0.5, rgba(col, 0.09));
      grad.addColorStop(1, rgba(col, 0));
      g.fillStyle = grad;
      g.fillRect(cx - rr, cy - rr, rr * 2, rr * 2);
    }
    g.restore();
  } else if (t === 'debris') {
    for (let i = 0; i < 11; i++) {
      const a = rnd() * TAU;
      const d = rnd() * HEX * 0.7;
      const px = x + Math.cos(a) * d;
      const py = y + Math.sin(a) * d;
      const len = 2.5 + rnd() * 7;
      const rot = rnd() * TAU;
      g.save();
      g.translate(px, py);
      g.rotate(rot);
      const v = 110 + Math.floor(rnd() * 90);
      g.fillStyle = `rgba(${v},${v + 12},${v + 26},0.9)`;
      g.beginPath();
      g.moveTo(-len, -1.2); g.lineTo(len * 0.6, -2.2 - rnd() * 2); g.lineTo(len, 1); g.lineTo(-len * 0.4, 2 + rnd() * 2);
      g.closePath();
      g.fill();
      g.strokeStyle = 'rgba(8,12,20,0.7)';
      g.lineWidth = 0.8;
      g.stroke();
      g.restore();
    }
    // a faint glint
    g.fillStyle = 'rgba(255,190,120,0.5)';
    g.beginPath(); g.arc(x + (rnd() - 0.5) * 20, y + (rnd() - 0.5) * 20, 1.6, 0, TAU); g.fill();
  }
}

// ───────────────────────────── backdrop ─────────────────────────────

/** Screen-space starfield with a mood that matches the galaxy tile the battle is on. */
export function drawBackdrop(c: HTMLCanvasElement, terrain: Terrain, seed: number, starColor: string | null): void {
  const g = c.getContext('2d')!;
  const w = c.width;
  const hgt = c.height;
  const rnd = mulberry(seed || 7);
  const bg = g.createLinearGradient(0, 0, w * 0.3, hgt);
  bg.addColorStop(0, '#050a16');
  bg.addColorStop(0.5, '#070d1c');
  bg.addColorStop(1, '#03050b');
  g.fillStyle = bg;
  g.fillRect(0, 0, w, hgt);

  const blob = (x: number, y: number, r: number, col: string, a: number) => {
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, rgba(col, a));
    grad.addColorStop(0.5, rgba(col, a * 0.4));
    grad.addColorStop(1, rgba(col, 0));
    g.fillStyle = grad;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  };
  g.globalCompositeOperation = 'lighter';
  const haze: Record<Terrain, [string[], number, number]> = {
    empty: [['#1c3c7a', '#2a2a6e'], 3, 0.16],
    system: [['#1c3c7a', '#3a2a5e'], 3, 0.14],
    nebula: [['#7a2cc0', '#c0408f', '#3050c0'], 8, 0.2],
    asteroids: [['#6b4a2a', '#3a3a50'], 5, 0.16],
    blackhole: [['#501c70', '#70301c'], 5, 0.18],
  };
  const [cols, count, alpha] = haze[terrain] ?? haze.empty;
  for (let i = 0; i < count; i++) {
    blob(rnd() * w, rnd() * hgt, (0.25 + rnd() * 0.35) * Math.max(w, hgt), cols[Math.floor(rnd() * cols.length)], alpha * (0.6 + rnd() * 0.6));
  }
  // stars
  const n = Math.round((w * hgt) / 2600);
  for (let i = 0; i < n; i++) {
    const x = rnd() * w;
    const y = rnd() * hgt;
    const m = rnd();
    const r = m > 0.985 ? 1.8 : m > 0.9 ? 1.2 : 0.7;
    const a = 0.25 + rnd() * 0.6;
    const tint = rnd();
    g.fillStyle = tint > 0.85 ? `rgba(255,220,190,${a})` : tint > 0.7 ? `rgba(180,210,255,${a})` : `rgba(255,255,255,${a})`;
    g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill();
    if (m > 0.985) blob(x, y, 9, '#bcdcff', 0.35);
  }
  if (terrain === 'system') {
    // the system's star glaring in from a corner, and a planet's limb
    const col = starColor ?? '#ffd9a0';
    blob(w * 0.5, -hgt * 0.25, hgt * 0.75, col, 0.28);
    blob(w * 0.5, -hgt * 0.1, hgt * 0.3, '#ffffff', 0.22);
    g.globalCompositeOperation = 'source-over';
    const px = w * 0.93;
    const py = hgt * 1.12;
    const pr = hgt * 0.36;
    const pg = g.createRadialGradient(px - pr * 0.5, py - pr * 0.7, pr * 0.1, px, py, pr);
    pg.addColorStop(0, '#3d6d9a');
    pg.addColorStop(0.6, '#15304d');
    pg.addColorStop(1, '#050b14');
    g.fillStyle = pg;
    g.beginPath(); g.arc(px, py, pr, 0, TAU); g.fill();
    g.strokeStyle = 'rgba(120,200,255,0.25)';
    g.lineWidth = 3;
    g.beginPath(); g.arc(px, py, pr + 2, Math.PI, TAU); g.stroke();
  } else if (terrain === 'blackhole') {
    blob(w * 0.85, hgt * 0.15, hgt * 0.3, '#ff9a4a', 0.2);
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = '#000';
    g.beginPath(); g.arc(w * 0.85, hgt * 0.15, hgt * 0.08, 0, TAU); g.fill();
  }
  g.globalCompositeOperation = 'source-over';
  // vignette
  const vg = g.createRadialGradient(w / 2, hgt / 2, Math.min(w, hgt) * 0.45, w / 2, hgt / 2, Math.max(w, hgt) * 0.75);
  vg.addColorStop(0, 'rgba(0,0,0,0)');
  vg.addColorStop(1, 'rgba(0,0,0,0.55)');
  g.fillStyle = vg;
  g.fillRect(0, 0, w, hgt);
}
