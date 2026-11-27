/** Draws one frame of the galaxy map. Reads state + caches, never mutates the game. */
import { key } from '../../core/hex';
import { HUMAN, type GameState, type Hex, type Id, type StarSystem } from '../../core/types';
import type { UI } from '../app';
import { drawAsteroids, drawBlackHole, drawNebula, drawStar, type Art, type TileArt } from './art';
import type { Backdrop } from './backdrop';
import type { Camera } from './camera';
import type { Derived, Glyph, PathPreview, Token } from './derived';
import { clamp, easeInOut, HEX, hexCentre, hexPath, makeCanvas, mix, rgba, TAU } from './util';

export interface TokenAnim { pts: { x: number; y: number }[]; t0: number; dur: number; fromOx: number; fromOy: number }
export interface Flash { x: number; y: number; t0: number; color: string }

export interface View {
  ui: UI;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  W: number; H: number; dpr: number;
  cam: Camera;
  backdrop: Backdrop | null;
  art: Art | null;
  derived: Derived | null;
  /** ms, performance.now() based */
  time: number;
  hover: Hex | null;
  mouse: { x: number; y: number; inside: boolean };
  dragging: boolean;
  preview: PathPreview | null;
  anims: Map<Id, TokenAnim>;
  headings: Map<Id, number>;
  flashes: Flash[];
  veil: HTMLCanvasElement | null;
}

const FONT = '"Exo 2", "Segoe UI", system-ui, sans-serif';
const ACCENT = '#6ee7ff';
const WAR = '#ff3b4e';
const VEIL = 'rgba(2,5,12,0.66)';
const VEIL_RES = 0.5;

export const tokenRadius = (zoom: number): number => clamp(HEX * zoom * 0.27, 7.5, 21);

/** Where a token is right now (world hex-centre position, slot offset, heading), following its move animation. */
export function tokenPose(v: View, t: Token): { wx: number; wy: number; ox: number; oy: number; heading: number; moving: boolean } {
  const anim = v.anims.get(t.fleet.id);
  let heading = v.headings.get(t.fleet.id) ?? -Math.PI / 2;
  if (!anim) return { wx: t.x, wy: t.y, ox: t.ox, oy: t.oy, heading, moving: false };
  const raw = clamp((v.time - anim.t0) / anim.dur, 0, 1);
  const u = easeInOut(raw);
  const segs = anim.pts.length - 1;
  const f = Math.min(segs - 1e-6, u * segs);
  const i = Math.max(0, Math.floor(f));
  const a = anim.pts[i];
  const b = anim.pts[Math.min(segs, i + 1)];
  const k = f - i;
  if (b.x !== a.x || b.y !== a.y) {
    heading = Math.atan2(b.y - a.y, b.x - a.x);
    v.headings.set(t.fleet.id, heading);
  }
  return {
    wx: a.x + (b.x - a.x) * k, wy: a.y + (b.y - a.y) * k,
    ox: anim.fromOx + (t.ox - anim.fromOx) * u, oy: anim.fromOy + (t.oy - anim.fromOy) * u,
    heading, moving: true,
  };
}

function tokenScreen(v: View, t: Token): { x: number; y: number; r: number; heading: number; moving: boolean } {
  const p = tokenPose(v, t);
  const z = v.cam.zoom;
  const r = tokenRadius(z);
  const len = Math.hypot(p.ox, p.oy);
  let dx = 0;
  let dy = 0;
  if (len > 0.001) {
    const px = Math.max(len * HEX * z, r * 3.3 * len);
    dx = (p.ox / len) * px;
    dy = (p.oy / len) * px;
  }
  return { x: v.cam.toScreenX(p.wx) + dx, y: v.cam.toScreenY(p.wy) + dy, r, heading: p.heading, moving: p.moving };
}

function segments(ctx: CanvasRenderingContext2D, segs: number[]): void {
  ctx.beginPath();
  for (let i = 0; i < segs.length; i += 4) {
    ctx.moveTo(segs[i], segs[i + 1]);
    ctx.lineTo(segs[i + 2], segs[i + 3]);
  }
}

const GLYPHS: Record<Exclude<Glyph, 'pod'>, number[]> = {
  dart: [0, -1, 0.5, 0.8, 0, 0.42, -0.5, 0.8],
  chevron: [0, -1, 0.82, 0.74, 0, 0.3, -0.82, 0.74],
  heavy: [0, -1, 0.5, -0.25, 0.92, 0.8, 0.32, 0.52, 0, 0.86, -0.32, 0.52, -0.92, 0.8, -0.5, -0.25],
};

function drawToken(v: View, t: Token, selected: boolean): void {
  const ctx = v.ctx;
  const { x, y, r, heading } = tokenScreen(v, t);
  if (x < -40 || y < -40 || x > v.W + 40 || y > v.H + 40) return;
  const time = v.time / 1000;
  const dim = t.spent && !selected;
  const rim = dim ? mix(t.color, '#0b1322', 0.45) : t.color;

  if (selected) {
    const pulse = 0.5 + 0.5 * Math.sin(time * 4.2);
    ctx.strokeStyle = rgba('#ffffff', 0.35 + 0.5 * pulse);
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(x, y, r + 4 + pulse * 3, 0, TAU);
    ctx.stroke();
    ctx.strokeStyle = rgba(t.color, 0.35 * (1 - pulse));
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(x, y, r + 8 + pulse * 5, 0, TAU);
    ctx.stroke();
  }
  if (t.war || t.attacking) {
    const pulse = t.attacking ? 0.5 + 0.5 * Math.sin(time * 6) : 1;
    ctx.strokeStyle = rgba(WAR, 0.55 + 0.45 * pulse);
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 3]);
    ctx.lineDashOffset = -time * 8;
    ctx.beginPath();
    ctx.arc(x, y, r + 3.5, 0, TAU);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  // soft glow for fleets that can still act
  if (!dim) {
    ctx.strokeStyle = rgba(t.color, 0.22);
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(x, y, r + 0.5, 0, TAU);
    ctx.stroke();
  }
  // plate
  ctx.fillStyle = dim ? 'rgba(7,12,22,0.9)' : mix('#060c18', t.color, 0.16, 0.94);
  ctx.strokeStyle = rim;
  ctx.lineWidth = t.own ? 2 : 1.6;
  ctx.beginPath();
  if (t.own) ctx.arc(x, y, r, 0, TAU);
  else {
    // foreign fleets sit on a diamond plate so they read differently even in similar colours
    const d = r * 1.16;
    ctx.moveTo(x, y - d); ctx.lineTo(x + d, y); ctx.lineTo(x, y + d); ctx.lineTo(x - d, y); ctx.closePath();
  }
  ctx.fill();
  ctx.stroke();

  // ship glyph
  const gs = r * 0.62;
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = dim ? mix(t.color, '#0b1322', 0.4) : mix(t.color, '#ffffff', 0.25);
  if (t.glyph === 'pod') {
    ctx.beginPath();
    hexPath(ctx, 0, 0, gs * 0.95);
    ctx.fill();
    ctx.fillStyle = 'rgba(6,12,24,0.9)';
    ctx.beginPath();
    ctx.arc(0, 0, gs * 0.36, 0, TAU);
    ctx.fill();
  } else {
    ctx.rotate(heading + Math.PI / 2);
    const g = GLYPHS[t.glyph];
    ctx.beginPath();
    ctx.moveTo(g[0] * gs, g[1] * gs);
    for (let i = 2; i < g.length; i += 2) ctx.lineTo(g[i] * gs, g[i + 1] * gs);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  // health bar
  const bw = r * 1.7;
  const by = y + r + (t.own ? 3 : 5);
  ctx.fillStyle = 'rgba(0,0,0,0.7)';
  ctx.fillRect(x - bw / 2 - 1, by - 1, bw + 2, 5);
  ctx.fillStyle = t.health > 0.6 ? '#5fe08a' : t.health > 0.3 ? '#ffc857' : '#ff5e7a';
  if (dim) ctx.globalAlpha = 0.7;
  ctx.fillRect(x - bw / 2, by, bw * clamp(t.health, 0.04, 1), 3);
  ctx.globalAlpha = 1;

  // ship-count badge
  const fs = r < 10 ? 8.5 : 10;
  const label = String(t.ships);
  ctx.font = `600 ${fs}px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const br = fs * 0.72;
  const bx = x + r * 0.82;
  const byy = y + r * 0.7;
  const bwid = Math.max(br * 2, ctx.measureText(label).width + 6);
  ctx.fillStyle = '#081120';
  ctx.strokeStyle = rim;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.roundRect(bx - bwid / 2, byy - br, bwid, br * 2, br);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = dim ? '#aebcd0' : '#ffffff';
  ctx.fillText(label, bx, byy + 0.5);

  if (t.extra > 0) {
    const el = `+${t.extra}`;
    const ew = ctx.measureText(el).width + 7;
    const ex = x + r * 0.9;
    const ey = y - r * 0.85;
    ctx.fillStyle = '#1b2a44';
    ctx.strokeStyle = 'rgba(200,220,255,0.7)';
    ctx.beginPath();
    ctx.roundRect(ex - ew / 2, ey - br, ew, br * 2, br);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#e6f0ff';
    ctx.fillText(el, ex, ey + 0.5);
  }
  if (t.war || t.attacking) {
    const wx = x - r * 0.85;
    const wy = y - r * 0.85;
    ctx.fillStyle = WAR;
    ctx.beginPath();
    ctx.arc(wx, wy, fs * 0.72, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = `${fs}px ${FONT}`;
    ctx.fillText('⚔', wx, wy + 0.5);
  }
}

function chip(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string, W: number, H: number): void {
  ctx.font = `600 12px ${FONT}`;
  const w = ctx.measureText(text).width + 16;
  const h = 22;
  const px = clamp(x, 6, W - w - 6);
  const py = clamp(y, 58, H - h - 6);
  ctx.fillStyle = 'rgba(5,12,24,0.94)';
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.roundRect(px, py, w, h, 11);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, px + 8, py + h / 2 + 0.5);
}

function drawPreview(v: View, state: GameState, p: PathPreview): void {
  const ctx = v.ctx;
  const z = v.cam.zoom;
  const fleet = state.fleets[p.fleetId];
  if (!fleet) return;
  const color = p.attack ? WAR : '#e9f7ff';
  const tc = hexCentre(p.target.q, p.target.r);
  // target marker
  ctx.strokeStyle = rgba(color, 0.95);
  ctx.fillStyle = rgba(color, p.attack ? 0.16 : 0.08);
  ctx.lineWidth = 2.2 / z;
  ctx.beginPath();
  hexPath(ctx, tc.x, tc.y, HEX * 0.9);
  ctx.fill();
  ctx.stroke();
  if (!p.path) return;
  const start = hexCentre(fleet.hex.q, fleet.hex.r);
  const pts = [start, ...p.path.map((h) => hexCentre(h.q, h.r))];
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // this turn: solid
  if (p.now > 0) {
    ctx.strokeStyle = rgba(color, 0.25);
    ctx.lineWidth = 7 / z;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i <= p.now; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.stroke();
    ctx.strokeStyle = rgba(color, 0.95);
    ctx.lineWidth = 2.6 / z;
    ctx.stroke();
  }
  // later turns: dashed
  if (p.now < p.path.length) {
    ctx.strokeStyle = rgba(color, 0.6);
    ctx.lineWidth = 2.2 / z;
    ctx.setLineDash([7 / z, 7 / z]);
    ctx.beginPath();
    ctx.moveTo(pts[p.now].x, pts[p.now].y);
    for (let i = p.now + 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  // step dots
  ctx.fillStyle = rgba(color, 0.95);
  for (let i = 1; i < pts.length; i++) {
    ctx.globalAlpha = i <= p.now ? 1 : 0.6;
    ctx.beginPath();
    ctx.arc(pts[i].x, pts[i].y, (i === p.now || i === pts.length - 1 ? 4.2 : 2.6) / z, 0, TAU);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.lineCap = 'butt';
}

export function drawFrame(v: View): void {
  const { ctx, cam, W, H, dpr } = v;
  const z = cam.zoom;
  const time = v.time / 1000;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (v.backdrop) v.backdrop.draw(ctx, W, H, cam.x, cam.y, z, v.time);
  else { ctx.fillStyle = '#03060d'; ctx.fillRect(0, 0, W, H); }

  const state = v.ui.state;
  const art = v.art;
  const d = v.derived;
  if (!state || !art || !d) return;
  const me = state.players[HUMAN];
  const sel = v.ui.selection;

  const world = () => ctx.setTransform(dpr * z, 0, 0, dpr * z, dpr * (cam.cx - cam.x * z), dpr * (cam.cy - cam.y * z));
  const screen = () => ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  world();

  // ── cull ──
  const pad = HEX * 1.8;
  const x0 = cam.toWorldX(0) - pad;
  const x1 = cam.toWorldX(W) + pad;
  const y0 = cam.toWorldY(0) - pad;
  const y1 = cam.toWorldY(H) + pad;
  const shown: TileArt[] = [];
  // uncharted hexes only get a ghost of the grid: the galaxy's extent is known, its contents are not
  ctx.beginPath();
  for (const t of art.tiles) {
    if (t.x < x0 || t.x > x1 || t.y < y0 || t.y > y1) continue;
    if (me.explored[t.key]) shown.push(t);
    else hexPath(ctx, t.x, t.y, HEX);
  }
  ctx.strokeStyle = 'rgba(120,170,255,0.085)';
  ctx.lineWidth = 1 / z;
  ctx.stroke();

  // ── ground: explored tint, territory, grid ──
  ctx.fillStyle = 'rgba(64,110,190,0.07)';
  ctx.beginPath();
  for (const t of shown) hexPath(ctx, t.x, t.y, HEX);
  ctx.fill();
  const terr: Record<number, TileArt[]> = {};
  for (const t of shown) {
    const o = d.territory[t.key];
    if (o !== undefined) (terr[o] ??= []).push(t);
  }
  for (const o in terr) {
    ctx.fillStyle = rgba(state.players[o]?.color ?? '#ffffff', 0.11);
    ctx.beginPath();
    for (const t of terr[o]) hexPath(ctx, t.x, t.y, HEX);
    ctx.fill();
  }
  ctx.strokeStyle = `rgba(130,185,255,${z < 0.6 ? 0.07 : 0.1})`;
  ctx.lineWidth = 1 / z;
  ctx.beginPath();
  for (const t of shown) hexPath(ctx, t.x, t.y, HEX);
  ctx.stroke();

  // ── terrain ──
  for (const t of shown) if (t.neb) drawNebula(ctx, art, t);
  for (const t of shown) if (t.rocks) drawAsteroids(ctx, t, z);
  for (const t of shown) {
    if (!t.bh) continue;
    drawBlackHole(ctx, t, v.time);
    if (z > 0.7) {
      ctx.save();
      ctx.translate(t.x, t.y);
      ctx.strokeStyle = `rgba(255,95,80,${clamp((z - 0.7) * 1.2, 0, 0.42)})`;
      ctx.lineWidth = 1.5 / z;
      ctx.setLineDash([6 / z, 6 / z]);
      ctx.lineDashOffset = (-time * 5) / z;
      segments(ctx, t.bh.danger);
      ctx.stroke();
      ctx.restore();
    }
  }
  ctx.setLineDash([]);

  // ── territory borders ──
  ctx.lineCap = 'round';
  for (const o in d.borders) {
    const color = state.players[o]?.color ?? '#ffffff';
    segments(ctx, d.borders[o]);
    ctx.strokeStyle = rgba(color, 0.16);
    ctx.lineWidth = 5 / z;
    ctx.stroke();
    ctx.strokeStyle = rgba(color, 0.62);
    ctx.lineWidth = 1.6 / z;
    ctx.stroke();
  }
  ctx.lineCap = 'butt';

  // ── stars + ownership rings ──
  for (const t of shown) {
    if (!t.star || !t.systemId) continue;
    const sys: StarSystem | undefined = state.systems[t.systemId];
    if (!sys) continue;
    drawStar(ctx, art, t, sys, v.time, z);
    const owner = d.knownOwner[sys.id];
    if (owner !== null && owner !== undefined) {
      const color = state.players[owner]?.color ?? '#ffffff';
      const capital = state.players[owner]?.capitalSystemId === sys.id;
      ctx.strokeStyle = rgba(color, 0.9);
      ctx.lineWidth = Math.max(1.6 / z, HEX * 0.035);
      ctx.beginPath();
      ctx.arc(t.x, t.y, HEX * 0.56, 0, TAU);
      ctx.stroke();
      if (capital) {
        ctx.strokeStyle = rgba(color, 0.55);
        ctx.lineWidth = Math.max(1 / z, HEX * 0.02);
        ctx.beginPath();
        ctx.arc(t.x, t.y, HEX * 0.66, 0, TAU);
        ctx.stroke();
      }
    }
  }

  // ── fog of war ──
  const vw = Math.ceil(W * VEIL_RES);
  const vh = Math.ceil(H * VEIL_RES);
  if (!v.veil || v.veil.width !== vw || v.veil.height !== vh) v.veil = makeCanvas(vw, vh);
  const f = v.veil.getContext('2d')!;
  f.setTransform(1, 0, 0, 1, 0, 0);
  f.globalCompositeOperation = 'source-over';
  f.clearRect(0, 0, vw, vh);
  f.fillStyle = VEIL;
  f.fillRect(0, 0, vw, vh);
  f.globalCompositeOperation = 'destination-out';
  f.setTransform(VEIL_RES * z, 0, 0, VEIL_RES * z, VEIL_RES * (cam.cx - cam.x * z), VEIL_RES * (cam.cy - cam.y * z));
  f.imageSmoothingEnabled = true;
  f.drawImage(d.fog.canvas, d.fog.x, d.fog.y, d.fog.w, d.fog.h);
  screen();
  ctx.drawImage(v.veil, 0, 0, W, H);
  world();

  // ── reachable hexes of the selected fleet ──
  const selToken = sel.fleetId ? d.tokenOf[sel.fleetId] : undefined;
  if (d.reach && selToken && sel.fleetId === d.reachFleet) {
    const color = selToken.color;
    ctx.fillStyle = rgba(color, 0.1);
    ctx.beginPath();
    for (const k in d.reach) {
      const t = art.byKey[k];
      if (t) hexPath(ctx, t.x, t.y, HEX * 0.97);
    }
    if (d.reachEdges.length > 0) hexPath(ctx, selToken.x, selToken.y, HEX * 0.97);
    ctx.fill();
    segments(ctx, d.reachEdges);
    ctx.lineCap = 'round';
    ctx.strokeStyle = rgba(color, 0.18);
    ctx.lineWidth = 6 / z;
    ctx.stroke();
    ctx.strokeStyle = mix(color, '#ffffff', 0.35, 0.8);
    ctx.lineWidth = 1.8 / z;
    ctx.stroke();
    ctx.lineCap = 'butt';
  }

  // ── stored multi-turn orders ──
  ctx.lineCap = 'round';
  for (const t of d.tokens) {
    const path = t.fleet.path;
    if (!t.own || !path || path.length === 0) continue;
    const selected = t.fleet.id === sel.fleetId;
    ctx.strokeStyle = rgba(t.color, selected ? 0.95 : 0.55);
    ctx.lineWidth = (selected ? 3 : 2.4) / z;
    ctx.setLineDash([0.01, 8 / z]);
    ctx.beginPath();
    const pose = tokenPose(v, t);
    ctx.moveTo(pose.wx, pose.wy);
    let end = { x: t.x, y: t.y };
    for (const h of path) {
      end = hexCentre(h.q, h.r);
      ctx.lineTo(end.x, end.y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineWidth = 1.8 / z;
    ctx.beginPath();
    ctx.arc(end.x, end.y, HEX * 0.2, 0, TAU);
    ctx.stroke();
    ctx.fillStyle = rgba(t.color, selected ? 0.95 : 0.6);
    ctx.beginPath();
    ctx.arc(end.x, end.y, HEX * 0.07, 0, TAU);
    ctx.fill();
  }
  ctx.lineCap = 'butt';

  // ── pending battles: line from the attacker to the contested hex ──
  for (const pb of state.pendingBattles) {
    if (pb.attacker !== HUMAN && pb.defender !== HUMAN) continue;
    const a = hexCentre(pb.fromHex.q, pb.fromHex.r);
    const b = hexCentre(pb.hex.q, pb.hex.r);
    ctx.strokeStyle = rgba(WAR, 0.6 + 0.3 * Math.sin(time * 6));
    ctx.lineWidth = 3 / z;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.beginPath();
    hexPath(ctx, b.x, b.y, HEX * 0.92);
    ctx.stroke();
  }

  // ── hover + order preview ──
  if (v.hover && v.mouse.inside && !v.dragging && state.tiles[key(v.hover)]) {
    const c = hexCentre(v.hover.q, v.hover.r);
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    ctx.strokeStyle = 'rgba(255,255,255,0.5)';
    ctx.lineWidth = 1.5 / z;
    ctx.beginPath();
    hexPath(ctx, c.x, c.y, HEX * 0.96);
    ctx.fill();
    ctx.stroke();
  }
  if (v.preview && !v.dragging) drawPreview(v, state, v.preview);

  // ── selected system ring ──
  if (sel.systemId) {
    const sys = state.systems[sel.systemId];
    if (sys && me.explored[key(sys.hex)]) {
      const c = hexCentre(sys.hex.q, sys.hex.r);
      const R = HEX * 0.8;
      ctx.save();
      ctx.translate(c.x, c.y);
      ctx.rotate(time * 0.7);
      ctx.strokeStyle = rgba(ACCENT, 0.2);
      ctx.lineWidth = 6 / z;
      ctx.beginPath();
      ctx.arc(0, 0, R, 0, TAU);
      ctx.stroke();
      ctx.strokeStyle = ACCENT;
      ctx.lineWidth = 2.2 / z;
      for (let i = 0; i < 4; i++) {
        ctx.beginPath();
        ctx.arc(0, 0, R, i * (TAU / 4) + 0.22, (i + 1) * (TAU / 4) - 0.22);
        ctx.stroke();
      }
      ctx.rotate(-time * 1.6);
      ctx.strokeStyle = rgba(ACCENT, 0.55);
      ctx.lineWidth = 1.2 / z;
      ctx.setLineDash([HEX * 0.05, HEX * 0.12]);
      ctx.beginPath();
      ctx.arc(0, 0, R + HEX * 0.1, 0, TAU);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }
  }

  // ── click feedback ──
  for (const fl of v.flashes) {
    const u = clamp((v.time - fl.t0) / 420, 0, 1);
    ctx.strokeStyle = rgba(fl.color, 1 - u);
    ctx.lineWidth = 2.5 / z;
    ctx.beginPath();
    hexPath(ctx, fl.x, fl.y, HEX * (0.55 + 0.45 * u));
    ctx.stroke();
  }

  // ════════ screen space: labels, fleets, cursor hint ════════
  screen();
  const fs = clamp(9 + 3.4 * z, 10, 15.5);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.lineJoin = 'round';
  for (const t of shown) {
    if (!t.systemId) continue;
    const sys = state.systems[t.systemId];
    if (!sys) continue;
    const owner = d.knownOwner[sys.id];
    const owned = owner !== null && owner !== undefined;
    const visible = !!me.visible[t.key];
    const selected = sel.systemId === sys.id;
    // at whole-galaxy zoom only the names that matter stay fully lit
    let alpha = visible ? 1 : 0.62;
    if (!owned && !selected && z < 0.55) alpha *= 0.7;
    const capital = owned && state.players[owner]?.capitalSystemId === sys.id;
    const sx = cam.toScreenX(t.x);
    const sy = cam.toScreenY(t.y) + HEX * z * (owned ? 0.68 : 0.5) + 2;
    const size = owned || selected ? fs : fs - 1;
    ctx.font = `600 ${size}px ${FONT}`;
    const text = capital ? `★ ${sys.name}` : sys.name;
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = 'rgba(2,5,12,0.9)';
    ctx.lineWidth = 3.2;
    ctx.strokeText(text, sx, sy);
    ctx.fillStyle = owned ? mix(state.players[owner]?.color ?? '#ffffff', '#ffffff', 0.3) : selected ? '#ffffff' : '#c6d6ee';
    ctx.fillText(text, sx, sy);
  }
  ctx.globalAlpha = 1;

  // fleets: selected one last so it is on top
  let top: Token | null = null;
  for (const t of d.tokens) {
    if (t.fleet.id === sel.fleetId) { top = t; continue; }
    drawToken(v, t, false);
  }
  if (top) drawToken(v, top, true);

  // cursor hint for a move order
  const p = v.preview;
  if (p && v.mouse.inside && !v.dragging) {
    let text: string;
    let color = '#dff3ff';
    if (!p.path) { text = '✕ No route'; color = '#ff9aa8'; }
    else {
      const eta = p.turns <= 1 ? 'this turn' : `${p.turns} turns`;
      text = p.attack ? `⚔ Attack · ${eta}` : `➤ ${eta}`;
      if (p.attack) color = '#ff7a88';
    }
    chip(ctx, text, v.mouse.x + 18, v.mouse.y - 30, color, W, H);
  }
}
