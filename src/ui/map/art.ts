/**
 * Static, procedurally generated terrain art for the galaxy map.
 * Everything random is derived from the hex coordinate + game seed once, so nothing jitters between frames.
 */
import { BLACKHOLE_PULL_RANGE } from '../../core/data/rules';
import { hexesInRange, keyOf } from '../../core/hex';
import type { GameState, HexKey, Id, PlanetType, StarSystem, Terrain } from '../../core/types';
import { CORNERS, hashHex, hashText, HEX, hexCentre, makeCanvas, mulberry, rgba, rgbOf, TAU } from './util';

interface Rock { x: number; y: number; r: number; pts: number[]; shade: number }
interface PlanetArt { orbit: number; speed: number; phase: number; color: string; size: number }

export interface TileArt {
  key: HexKey; q: number; r: number; x: number; y: number;
  terrain: Terrain;
  systemId?: Id;
  rocks?: Rock[];
  dust?: number[];
  neb?: { sprite: number; rot: number; scale: number; ox: number; oy: number };
  star?: { size: number; phase: number; planets: PlanetArt[] };
  bh?: { phase: number; tilt: number; danger: number[] };
}

export interface Art {
  tiles: TileArt[];
  byKey: Record<HexKey, TileArt>;
  nebulaSprites: HTMLCanvasElement[];
  starSprites: Map<string, HTMLCanvasElement>;
  seed: number;
}

export const PLANET_COLOR: Record<PlanetType, string> = {
  terran: '#6fd08c', ocean: '#4da3ff', desert: '#e3b56b', ice: '#bfe9ff', volcanic: '#ff7043', barren: '#a39c93', gas: '#d6a8ff',
};

const NEBULA_TINTS: [string, string][] = [
  ['#b04cff', '#ff6fd8'], // violet → pink
  ['#3f7bff', '#6ee7ff'], // blue → cyan
  ['#ff5e9a', '#ffb36b'], // rose → amber
  ['#22c7a9', '#8dfff0'], // teal
];
const NEBULA_SHAPES = 4;

function nebulaSprite(seed: number, tint: [string, string]): HTMLCanvasElement {
  const S = 192;
  const c = makeCanvas(S, S);
  const g = c.getContext('2d')!;
  const rnd = mulberry(seed);
  const blob = (x: number, y: number, r: number, color: string, a: number) => {
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, rgba(color, a));
    grad.addColorStop(0.45, rgba(color, a * 0.5));
    grad.addColorStop(1, rgba(color, 0));
    g.fillStyle = grad;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  };
  // broad body
  for (let i = 0; i < 7; i++) {
    const a = rnd() * TAU;
    const d = rnd() * S * 0.2;
    blob(S / 2 + Math.cos(a) * d, S / 2 + Math.sin(a) * d, S * (0.2 + rnd() * 0.14), tint[0], 0.2 + rnd() * 0.14);
  }
  // brighter wisps
  g.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 6; i++) {
    const a = rnd() * TAU;
    const d = rnd() * S * 0.22;
    blob(S / 2 + Math.cos(a) * d, S / 2 + Math.sin(a) * d, S * (0.07 + rnd() * 0.1), tint[1], 0.1 + rnd() * 0.12);
  }
  // sparkles of embedded stars
  for (let i = 0; i < 9; i++) {
    const a = rnd() * TAU;
    const d = Math.sqrt(rnd()) * S * 0.3;
    g.fillStyle = `rgba(255,255,255,${0.25 + rnd() * 0.5})`;
    g.beginPath();
    g.arc(S / 2 + Math.cos(a) * d, S / 2 + Math.sin(a) * d, 0.5 + rnd() * 0.9, 0, TAU);
    g.fill();
  }
  return c;
}

function starSprite(color: string): HTMLCanvasElement {
  const S = 160;
  const c = makeCanvas(S, S);
  const g = c.getContext('2d')!;
  const m = S / 2;
  const [r, gg, b] = rgbOf(color);
  // wide soft bloom
  let grad = g.createRadialGradient(m, m, 0, m, m, m);
  grad.addColorStop(0, `rgba(${r},${gg},${b},0.5)`);
  grad.addColorStop(0.18, `rgba(${r},${gg},${b},0.26)`);
  grad.addColorStop(0.5, `rgba(${r},${gg},${b},0.07)`);
  grad.addColorStop(1, `rgba(${r},${gg},${b},0)`);
  g.fillStyle = grad;
  g.fillRect(0, 0, S, S);
  // diffraction spikes
  g.globalCompositeOperation = 'lighter';
  for (const [w, h] of [[m * 0.95, 1.6], [1.6, m * 0.95]] as const) {
    grad = g.createRadialGradient(m, m, 0, m, m, Math.max(w, h));
    grad.addColorStop(0, 'rgba(255,255,255,0.75)');
    grad.addColorStop(0.3, `rgba(${r},${gg},${b},0.3)`);
    grad.addColorStop(1, `rgba(${r},${gg},${b},0)`);
    g.fillStyle = grad;
    g.beginPath();
    g.ellipse(m, m, w, h, 0, 0, TAU);
    g.fill();
  }
  // hot core
  grad = g.createRadialGradient(m, m, 0, m, m, m * 0.24);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.45, 'rgba(255,255,255,0.95)');
  grad.addColorStop(0.7, `rgba(${Math.min(255, r + 60)},${Math.min(255, gg + 60)},${Math.min(255, b + 60)},0.75)`);
  grad.addColorStop(1, `rgba(${r},${gg},${b},0)`);
  g.fillStyle = grad;
  g.beginPath();
  g.arc(m, m, m * 0.24, 0, TAU);
  g.fill();
  return c;
}

/** Outline (flat x1,y1,x2,y2 list, relative to the centre hex) of all hexes within `range`. */
function regionOutline(range: number): number[] {
  const inside: Record<string, 1> = {};
  const cells = hexesInRange({ q: 0, r: 0 }, range);
  for (const h of cells) inside[keyOf(h.q, h.r)] = 1;
  const DIRS = [[1, 0], [0, 1], [-1, 1], [-1, 0], [0, -1], [1, -1]];
  const out: number[] = [];
  for (const h of cells) {
    const c = hexCentre(h.q, h.r);
    for (let d = 0; d < 6; d++) {
      if (inside[keyOf(h.q + DIRS[d][0], h.r + DIRS[d][1])]) continue;
      const a = CORNERS[d];
      const b = CORNERS[(d + 1) % 6];
      out.push(c.x + a.x * HEX, c.y + a.y * HEX, c.x + b.x * HEX, c.y + b.y * HEX);
    }
  }
  return out;
}

export function buildArt(state: GameState): Art {
  const seed = hashText(state.settings.seed + '|' + state.settings.galaxySize);
  const nebulaSprites: HTMLCanvasElement[] = [];
  for (let t = 0; t < NEBULA_TINTS.length; t++) {
    for (let s = 0; s < NEBULA_SHAPES; s++) nebulaSprites.push(nebulaSprite(seed + t * 131 + s * 17 + 1, NEBULA_TINTS[t]));
  }
  const danger = regionOutline(BLACKHOLE_PULL_RANGE);
  const tiles: TileArt[] = [];
  const byKey: Record<HexKey, TileArt> = {};
  for (const k in state.tiles) {
    const t = state.tiles[k];
    const c = hexCentre(t.q, t.r);
    const art: TileArt = { key: k, q: t.q, r: t.r, x: c.x, y: c.y, terrain: t.terrain, systemId: t.systemId };
    const rnd = mulberry(hashHex(t.q, t.r, seed));
    if (t.terrain === 'asteroids') {
      const rocks: Rock[] = [];
      const n = 7 + Math.floor(rnd() * 5);
      for (let i = 0; i < n; i++) {
        const a = rnd() * TAU;
        const d = Math.sqrt(rnd()) * HEX * 0.7;
        const r = HEX * (0.045 + Math.pow(rnd(), 1.8) * 0.15);
        const pts: number[] = [];
        const verts = 6 + Math.floor(rnd() * 3);
        for (let v = 0; v < verts; v++) pts.push(0.68 + rnd() * 0.42);
        rocks.push({ x: Math.cos(a) * d, y: Math.sin(a) * d * 0.9, r, pts, shade: rnd() });
      }
      rocks.sort((p, q2) => p.r - q2.r);
      art.rocks = rocks;
      const dust: number[] = [];
      for (let i = 0; i < 14; i++) {
        const a = rnd() * TAU;
        const d = Math.sqrt(rnd()) * HEX * 0.85;
        dust.push(Math.cos(a) * d, Math.sin(a) * d);
      }
      art.dust = dust;
    } else if (t.terrain === 'nebula') {
      // neighbouring nebula hexes mostly share a tint so each cloud reads as one body
      const region = hashHex(Math.floor((t.q + 100) / 5), Math.floor((t.r + 100) / 5), seed + 7);
      const tint = region % NEBULA_TINTS.length;
      const shape = Math.floor(rnd() * NEBULA_SHAPES);
      art.neb = {
        sprite: tint * NEBULA_SHAPES + shape, rot: rnd() * TAU, scale: 0.92 + rnd() * 0.3,
        ox: (rnd() - 0.5) * HEX * 0.3, oy: (rnd() - 0.5) * HEX * 0.3,
      };
    } else if (t.terrain === 'blackhole') {
      art.bh = { phase: rnd() * TAU, tilt: -0.5 + rnd() * 0.5, danger };
    } else if (t.terrain === 'system' && t.systemId) {
      const sys: StarSystem | undefined = state.systems[t.systemId];
      const planets: PlanetArt[] = [];
      (sys?.planets ?? []).forEach((p, i) => {
        planets.push({
          orbit: HEX * (0.3 + i * 0.115), speed: (0.55 - i * 0.13) * (0.8 + rnd() * 0.4), phase: rnd() * TAU,
          color: PLANET_COLOR[p.type] ?? '#cccccc', size: HEX * (0.028 + p.size * 0.011),
        });
      });
      art.star = { size: 0.85 + rnd() * 0.35, phase: rnd() * TAU, planets };
    }
    tiles.push(art);
    byKey[k] = art;
  }
  return { tiles, byKey, nebulaSprites, starSprites: new Map(), seed };
}

// ───────────────────────────── drawing (world space) ─────────────────────────────

export function drawNebula(ctx: CanvasRenderingContext2D, art: Art, t: TileArt): void {
  const n = t.neb!;
  const size = HEX * 3.45 * n.scale;
  ctx.save();
  ctx.translate(t.x + n.ox, t.y + n.oy);
  ctx.rotate(n.rot);
  ctx.drawImage(art.nebulaSprites[n.sprite], -size / 2, -size / 2, size, size);
  ctx.restore();
}

const ROCK_DARK = ['#3a3531', '#3d3a38', '#40372f'];
const ROCK_LIGHT = ['#9a8f82', '#8d8a86', '#a58c74'];

export function drawAsteroids(ctx: CanvasRenderingContext2D, t: TileArt, zoom: number): void {
  const dust = t.dust!;
  ctx.fillStyle = 'rgba(190,175,155,0.4)';
  const ds = Math.max(0.9, 0.8 / zoom);
  for (let i = 0; i < dust.length; i += 2) ctx.fillRect(t.x + dust[i], t.y + dust[i + 1], ds, ds);
  for (const rock of t.rocks!) {
    const tone = Math.floor(rock.shade * 3) % 3;
    const n = rock.pts.length;
    const cx = t.x + rock.x;
    const cy = t.y + rock.y;
    ctx.fillStyle = ROCK_DARK[tone];
    ctx.beginPath();
    for (let v = 0; v < n; v++) {
      const a = (v / n) * TAU + rock.shade * 6;
      const rr = rock.r * rock.pts[v];
      if (v === 0) ctx.moveTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
      else ctx.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
    }
    ctx.closePath();
    ctx.fill();
    // lit face, offset toward the upper-left
    if (rock.r * zoom > 1.6) {
      ctx.fillStyle = ROCK_LIGHT[tone];
      ctx.beginPath();
      const ox = cx - rock.r * 0.16;
      const oy = cy - rock.r * 0.18;
      for (let v = 0; v < n; v++) {
        const a = (v / n) * TAU + rock.shade * 6;
        const rr = rock.r * rock.pts[v] * 0.7;
        if (v === 0) ctx.moveTo(ox + Math.cos(a) * rr, oy + Math.sin(a) * rr);
        else ctx.lineTo(ox + Math.cos(a) * rr, oy + Math.sin(a) * rr);
      }
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.fillStyle = 'rgba(160,148,134,0.8)';
      ctx.fill();
    }
  }
}

let conicOk: boolean | null = null;

export function drawBlackHole(ctx: CanvasRenderingContext2D, t: TileArt, timeMs: number): void {
  const bh = t.bh!;
  const spin = timeMs / 1000 * 0.35 + bh.phase;
  // faint halo
  const halo = ctx.createRadialGradient(t.x, t.y, HEX * 0.2, t.x, t.y, HEX * 1.05);
  halo.addColorStop(0, 'rgba(255,150,60,0.28)');
  halo.addColorStop(0.45, 'rgba(160,70,200,0.12)');
  halo.addColorStop(1, 'rgba(60,30,120,0)');
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(t.x, t.y, HEX * 1.05, 0, TAU);
  ctx.fill();

  if (conicOk === null) conicOk = typeof ctx.createConicGradient === 'function';
  const ringStyle = (): CanvasGradient | string => {
    if (!conicOk) return 'rgba(255,190,110,0.85)';
    const g = ctx.createConicGradient(spin, 0, 0);
    g.addColorStop(0, 'rgba(255,240,210,0.98)');
    g.addColorStop(0.12, 'rgba(255,170,80,0.9)');
    g.addColorStop(0.3, 'rgba(255,110,60,0.35)');
    g.addColorStop(0.5, 'rgba(255,225,170,0.95)');
    g.addColorStop(0.66, 'rgba(255,140,70,0.75)');
    g.addColorStop(0.84, 'rgba(210,90,160,0.3)');
    g.addColorStop(1, 'rgba(255,240,210,0.98)');
    return g;
  };
  const disc = (from: number, to: number) => {
    ctx.save();
    ctx.translate(t.x, t.y);
    ctx.rotate(bh.tilt);
    ctx.scale(1, 0.34);
    ctx.strokeStyle = ringStyle();
    ctx.lineWidth = HEX * 0.2;
    ctx.beginPath();
    ctx.arc(0, 0, HEX * 0.6, from, to);
    ctx.stroke();
    ctx.lineWidth = HEX * 0.05;
    ctx.globalAlpha = 0.55;
    ctx.beginPath();
    ctx.arc(0, 0, HEX * 0.8, from, to);
    ctx.stroke();
    ctx.restore();
  };
  disc(Math.PI, TAU); // far side of the accretion disc
  // event horizon with a thin photon ring
  ctx.fillStyle = '#000';
  ctx.beginPath();
  ctx.arc(t.x, t.y, HEX * 0.31, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,214,160,0.9)';
  ctx.lineWidth = HEX * 0.035;
  ctx.beginPath();
  ctx.arc(t.x, t.y, HEX * 0.325, 0, TAU);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255,170,90,0.3)';
  ctx.lineWidth = HEX * 0.09;
  ctx.beginPath();
  ctx.arc(t.x, t.y, HEX * 0.38, 0, TAU);
  ctx.stroke();
  disc(0, Math.PI); // near side passes in front
}

export function drawStar(ctx: CanvasRenderingContext2D, art: Art, t: TileArt, sys: StarSystem, timeMs: number, zoom: number): void {
  const s = t.star!;
  let sprite = art.starSprites.get(sys.starColor);
  if (!sprite) {
    sprite = starSprite(sys.starColor);
    art.starSprites.set(sys.starColor, sprite);
  }
  const time = timeMs / 1000;
  const pulse = 1 + 0.035 * Math.sin(time * 1.3 + s.phase);
  const size = HEX * 1.75 * s.size * pulse;
  ctx.drawImage(sprite, t.x - size / 2, t.y - size / 2, size, size);
  if (zoom < 0.5) return;
  // orbits + planets
  if (zoom > 1.05) {
    ctx.strokeStyle = 'rgba(170,205,255,0.13)';
    ctx.lineWidth = 0.8 / zoom;
    for (const p of s.planets) {
      ctx.beginPath();
      ctx.ellipse(t.x, t.y, p.orbit, p.orbit * 0.62, 0, 0, TAU);
      ctx.stroke();
    }
  }
  for (const p of s.planets) {
    const a = p.phase + time * p.speed * 0.25;
    const px = t.x + Math.cos(a) * p.orbit;
    const py = t.y + Math.sin(a) * p.orbit * 0.62;
    const r = Math.max(p.size, 1.3 / zoom);
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.arc(px, py, r, 0, TAU);
    ctx.fill();
  }
}
