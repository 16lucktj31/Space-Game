/**
 * The battle map: a canvas scene that draws the BattleState and plays the animations.
 *
 * The combat engine applies everything instantly, so the scene keeps its own "view" of every unit
 * (position, angle, shields / armour / hull as currently SHOWN). Animations move the views toward
 * what the engine already knows; syncViews() snaps them to the truth afterwards.
 */
import type { Sfx } from '../../audio';
import {
  ARC_DAMAGE, flakReduction, shieldsActive, unitById,
  type Arc, type AttackOutcome, type BattleState, type BattleUnit, type SideIndex,
} from '../../core/combat';
import { DIRS, distance, key, parseKey, pixelToHex } from '../../core/hex';
import type { Hex, HexKey, Id, WeaponType } from '../../core/types';
import { COLOR } from '../dom';
import { drawBackdrop, drawTerrain, shipRadius, shipSprite } from './art';
import type { Clock, Fx } from './fx';
import {
  angleDiff, clamp, CORNERS, easeInOut, facingAngle, HEX, hexCentre, hexPath, lerp, makeCanvas, mix, rgba, SQRT3, TAU,
} from './util';

export const ARC_COLOR: Record<Arc, string> = { front: '#8fb6e8', flank: '#ffc857', rear: '#5fe08a' };
export const arcBonusText = (arc: Arc): string => (ARC_DAMAGE[arc] > 1 ? `+${Math.round((ARC_DAMAGE[arc] - 1) * 100)}%` : '');

export interface UnitView {
  unit: BattleUnit;
  id: Id;
  x: number; y: number; angle: number;
  shields: number; armour: number; hull: number;
  /** trailing values for the white "damage just taken" part of the bars */
  lagS: number; lagA: number; lagH: number;
  alive: boolean;
  color: string;
  radius: number;
  shieldFlash: { t0: number; angle: number } | null;
  hitFlash: number;
  wreck: { rot: number; spin: number; dx: number; dy: number; t0: number } | null;
  thrust: boolean;
  phase: number;
  gone: boolean; // retreated off the field
}

export interface Overlay {
  /** the human may act right now (their turn, nothing animating) */
  interactive: boolean;
  selectedId: Id | null;
  hoverId: Id | null;
  hoverHex: Hex | null;
  hoverFacing: number | null;
  targetId: Id | null;
  rosterHoverId: Id | null;
  actingId: Id | null;
  moves: Record<HexKey, number> | null;
  path: Hex[] | null;
  targetable: Set<Id>;
  /** units of the human side that have nothing left to do this turn */
  done: Set<Id>;
}

export interface SceneOpts {
  canvas: HTMLCanvasElement;
  battle: BattleState;
  humanSide: SideIndex;
  colors: [string, string];
  names: [string, string];
  clock: Clock;
  fx: Fx;
  play: (sfx: Sfx, volume?: number) => void;
  starColor: string | null;
}

const IMPACT_DELAY: Record<WeaponType, number> = { laser: 70, railgun: 110, missile: 620, fighter: 700 };

export class Scene {
  readonly battle: BattleState;
  readonly views: UnitView[] = [];
  private byId = new Map<Id, UnitView>();
  readonly ov: Overlay = {
    interactive: false, selectedId: null, hoverId: null, hoverHex: null, hoverFacing: null, targetId: null, rosterHoverId: null,
    actingId: null, moves: null, path: null, targetable: new Set(), done: new Set(),
  };
  /** called when an attack lands (or misses) so the controller can reveal its log line and refresh panels */
  onImpact: (o: AttackOutcome) => void = () => { /* set by controller */ };
  onViewsChanged: () => void = () => { /* set by controller */ };

  private canvas: HTMLCanvasElement;
  private g: CanvasRenderingContext2D;
  private clock: Clock;
  private fx: Fx;
  private play: (sfx: Sfx, volume?: number) => void;
  private o: SceneOpts;
  private cssW = 1; private cssH = 1; private dpr = 1;
  private bounds = { minX: 0, minY: 0, maxX: 1, maxY: 1 };
  private fit = 1;
  zoom = 1;
  private cx = 0; private cy = 0;
  private backdrop: HTMLCanvasElement | null = null;
  private layer: HTMLCanvasElement | null = null;
  private layerRes = 1;
  private readonly PAD = 34;
  private realTime = 0;

  constructor(o: SceneOpts) {
    this.o = o;
    this.canvas = o.canvas;
    this.g = o.canvas.getContext('2d')!;
    this.battle = o.battle;
    this.clock = o.clock;
    this.fx = o.fx;
    this.play = o.play;
    let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
    for (const k of Object.keys(this.battle.grid.cells)) {
      const c = hexCentre(parseKey(k));
      minX = Math.min(minX, c.x); maxX = Math.max(maxX, c.x); minY = Math.min(minY, c.y); maxY = Math.max(maxY, c.y);
    }
    this.bounds = { minX: minX - HEX * SQRT3 / 2, maxX: maxX + HEX * SQRT3 / 2, minY: minY - HEX, maxY: maxY + HEX };
    this.cx = (this.bounds.minX + this.bounds.maxX) / 2;
    this.cy = (this.bounds.minY + this.bounds.maxY) / 2;
    for (const u of this.battle.units) {
      const c = hexCentre(u.pos);
      const v: UnitView = {
        unit: u, id: u.id, x: c.x, y: c.y, angle: facingAngle(u.facing),
        shields: u.shields, armour: u.armour, hull: u.hull, lagS: u.shields, lagA: u.armour, lagH: u.hull,
        alive: u.alive, color: o.colors[u.side], radius: shipRadius(u.hullId), shieldFlash: null, hitFlash: -1e9,
        wreck: null, thrust: false, phase: Math.random() * TAU, gone: false,
      };
      this.views.push(v);
      this.byId.set(u.id, v);
    }
  }

  view(id: Id | null | undefined): UnitView | undefined { return id ? this.byId.get(id) : undefined; }

  /** Snap every view to what the engine says (after animations, repairs, turn changes). */
  syncViews(): void {
    for (const v of this.views) {
      const u = v.unit;
      if (v.alive && !u.alive) this.killView(v, false);
      if (!u.alive) continue;
      const c = hexCentre(u.pos);
      v.x = c.x; v.y = c.y; v.angle = facingAngle(u.facing);
      v.shields = u.shields; v.armour = u.armour; v.hull = u.hull;
      v.thrust = false;
    }
    this.onViewsChanged();
  }

  // ───────────────────────────── camera ─────────────────────────────

  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(50, Math.floor(rect.width));
    const hgt = Math.max(50, Math.floor(rect.height));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (w === this.cssW && hgt === this.cssH && dpr === this.dpr && this.backdrop) return;
    this.cssW = w; this.cssH = hgt; this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(hgt * dpr);
    const bw = this.bounds.maxX - this.bounds.minX + 16;
    const bh = this.bounds.maxY - this.bounds.minY + this.PAD * 2;
    this.fit = Math.min(w / bw, hgt / bh);
    this.backdrop = makeCanvas(this.canvas.width, this.canvas.height);
    drawBackdrop(this.backdrop, this.battle.terrain, this.battle.rngState ^ 0x5bd1e995, this.o.starColor);
    this.buildLayer();
    this.clampCamera();
  }

  get scale(): number { return this.fit * this.zoom; }

  private clampCamera(): void {
    const halfW = this.cssW / 2 / this.scale;
    const halfH = this.cssH / 2 / this.scale;
    const midX = (this.bounds.minX + this.bounds.maxX) / 2;
    const midY = (this.bounds.minY + this.bounds.maxY) / 2;
    const slackX = Math.max(0, (this.bounds.maxX - this.bounds.minX) / 2 + this.PAD - halfW);
    const slackY = Math.max(0, (this.bounds.maxY - this.bounds.minY) / 2 + this.PAD - halfH);
    this.cx = clamp(this.cx, midX - slackX, midX + slackX);
    this.cy = clamp(this.cy, midY - slackY, midY + slackY);
  }

  toWorld(sx: number, sy: number): { x: number; y: number } {
    return { x: (sx - this.cssW / 2) / this.scale + this.cx, y: (sy - this.cssH / 2) / this.scale + this.cy };
  }
  toScreen(wx: number, wy: number): { x: number; y: number } {
    return { x: (wx - this.cx) * this.scale + this.cssW / 2, y: (wy - this.cy) * this.scale + this.cssH / 2 };
  }
  zoomAt(sx: number, sy: number, factor: number): void {
    const before = this.toWorld(sx, sy);
    this.zoom = clamp(this.zoom * factor, 1, 2.6);
    const after = this.toWorld(sx, sy);
    this.cx += before.x - after.x;
    this.cy += before.y - after.y;
    this.clampCamera();
  }
  panBy(dxScreen: number, dyScreen: number): void {
    this.cx -= dxScreen / this.scale;
    this.cy -= dyScreen / this.scale;
    this.clampCamera();
  }

  /** The battle hex under a screen position, or null when off the grid. */
  hexAt(sx: number, sy: number): Hex | null {
    const w = this.toWorld(sx, sy);
    const hx = pixelToHex(w.x, w.y, HEX);
    return this.battle.grid.cells[key(hx)] ? hx : null;
  }
  /** Which facing arrow of the selected ship is under a screen position (−1 = none). */
  arrowAt(sx: number, sy: number): number {
    const v = this.view(this.ov.selectedId);
    if (!v || !this.ov.interactive) return -1;
    const w = this.toWorld(sx, sy);
    for (let d = 0; d < 6; d++) {
      const a = facingAngle(d);
      const ax = v.x + Math.cos(a) * HEX * 0.866;
      const ay = v.y + Math.sin(a) * HEX * 0.866;
      if (Math.hypot(w.x - ax, w.y - ay) < HEX * 0.27) return d;
    }
    return -1;
  }

  // ───────────────────────────── static layer ─────────────────────────────

  private buildLayer(): void {
    const b = this.bounds;
    const res = clamp(this.fit * this.dpr * 1.6, 0.6, 3);
    this.layerRes = res;
    const w = (b.maxX - b.minX + this.PAD * 2) * res;
    const hgt = (b.maxY - b.minY + this.PAD * 2) * res;
    const c = makeCanvas(w, hgt);
    const g = c.getContext('2d')!;
    g.scale(res, res);
    g.translate(-b.minX + this.PAD, -b.minY + this.PAD);
    const grid = this.battle.grid;
    const cells = Object.keys(grid.cells).map((k) => ({ k, hex: parseKey(k), c: hexCentre(parseKey(k)), t: grid.cells[k] }));
    // deployment zones
    for (const cell of cells) {
      const col = cell.hex.q + Math.floor(cell.hex.r / 2);
      const side = col <= 3 ? 0 : col >= grid.cols - 4 ? 1 : -1;
      g.beginPath();
      hexPath(g, cell.c.x, cell.c.y, HEX);
      g.fillStyle = 'rgba(8,16,30,0.42)';
      g.fill();
      if (side >= 0) {
        const edge = side === 0 ? (3 - col) / 3 : (col - (grid.cols - 4)) / 3;
        g.fillStyle = rgba(this.o.colors[side as 0 | 1], 0.035 + 0.05 * edge);
        g.fill();
      }
    }
    // nebulae first (they bleed over hex borders), then rocks & debris
    for (const cell of cells) if (cell.t === 'nebula') drawTerrain(g, cell.t, cell.hex.q, cell.hex.r, cell.c.x, cell.c.y);
    g.lineWidth = 1;
    g.strokeStyle = 'rgba(120,190,255,0.16)';
    g.beginPath();
    for (const cell of cells) hexPath(g, cell.c.x, cell.c.y, HEX);
    g.stroke();
    for (const cell of cells) if (cell.t !== 'nebula' && cell.t !== 'open') drawTerrain(g, cell.t, cell.hex.q, cell.hex.r, cell.c.x, cell.c.y);
    // side labels
    g.font = `700 13px Orbitron, 'Segoe UI', sans-serif`;
    g.textBaseline = 'middle';
    const you = this.o.humanSide;
    g.textAlign = 'left';
    g.fillStyle = rgba(this.o.colors[0], 0.75);
    g.fillText(`◀ ATTACKER · ${this.o.names[0].toUpperCase()}${you === 0 ? ' (YOU)' : ''}`, b.minX + 4, b.minY - 16);
    g.textAlign = 'right';
    g.fillStyle = rgba(this.o.colors[1], 0.75);
    g.fillText(`${this.o.names[1].toUpperCase()}${you === 1 ? ' (YOU)' : ''} · DEFENDER ▶`, b.maxX - 4, b.minY - 16);
    this.layer = c;
  }

  // ───────────────────────────── frame ─────────────────────────────

  /** Advance and draw one frame. `dt` = virtual ms from the clock, `real` = real ms. */
  frame(dt: number, real: number): void {
    this.realTime += real;
    this.fx.update(dt, this.clock.now);
    for (const v of this.views) {
      const k = 1 - Math.pow(0.02, real / 1000);
      v.lagS = v.lagS > v.shields ? Math.max(v.shields, lerp(v.lagS, v.shields, k) - 0.02) : v.shields;
      v.lagA = v.lagA > v.armour ? Math.max(v.armour, lerp(v.lagA, v.armour, k) - 0.02) : v.armour;
      v.lagH = v.lagH > v.hull ? Math.max(v.hull, lerp(v.lagH, v.hull, k) - 0.02) : v.hull;
      if (v.thrust && v.alive && Math.random() < 0.6) {
        const a = v.angle + Math.PI + (Math.random() - 0.5) * 0.5;
        this.fx.spawn('glow', v.x + Math.cos(a) * v.radius * 0.9, v.y + Math.sin(a) * v.radius * 0.9, Math.cos(a) * 60, Math.sin(a) * 60, 260, 3.2, '#8fd8ff', -4, 2);
      }
      if (v.wreck && !this.fx.muted && Math.random() < 0.012) this.fx.smoke(v.x + v.wreck.dx, v.y + v.wreck.dy, 1, 5, 6, 1600, '#555a66');
    }
    this.draw();
  }

  private draw(): void {
    const g = this.g;
    const t = this.realTime;
    g.setTransform(1, 0, 0, 1, 0, 0);
    if (this.backdrop) g.drawImage(this.backdrop, 0, 0);
    else g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    const s = this.scale * this.dpr;
    const shake = this.fx.shakeAmp;
    const shx = shake ? (Math.random() * 2 - 1) * shake * this.dpr : 0;
    const shy = shake ? (Math.random() * 2 - 1) * shake * this.dpr : 0;
    g.setTransform(s, 0, 0, s, this.canvas.width / 2 - this.cx * s + shx, this.canvas.height / 2 - this.cy * s + shy);
    if (this.layer) {
      const b = this.bounds;
      g.drawImage(this.layer, b.minX - this.PAD, b.minY - this.PAD, this.layer.width / this.layerRes, this.layer.height / this.layerRes);
    }
    const ov = this.ov;
    const sel = this.view(ov.selectedId);
    const selUnit = sel?.unit;

    // ── hex overlays ──
    this.rangeLabels.length = 0;
    if (ov.interactive && sel && selUnit) {
      this.drawRanges(g, selUnit);
      if (ov.moves) {
        g.font = `600 11px 'Exo 2', sans-serif`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        const pulse = 0.5 + 0.5 * Math.sin(t / 420);
        for (const k of Object.keys(ov.moves)) {
          const c = hexCentre(parseKey(k));
          g.beginPath();
          hexPath(g, c.x, c.y, HEX - 2.5);
          g.fillStyle = rgba(sel.color, 0.13 + 0.04 * pulse);
          g.fill();
          g.strokeStyle = rgba(sel.color, 0.5);
          g.lineWidth = 1.2;
          g.stroke();
          g.fillStyle = 'rgba(220,236,255,0.6)';
          g.fillText(String(ov.moves[k]), c.x, c.y + HEX * 0.62);
        }
      }
      if (ov.path && ov.path.length) {
        g.strokeStyle = 'rgba(255,255,255,0.85)';
        g.lineWidth = 2.5;
        g.setLineDash([7, 6]);
        g.lineDashOffset = -t / 40;
        g.beginPath();
        g.moveTo(sel.x, sel.y);
        for (const p of ov.path) { const c = hexCentre(p); g.lineTo(c.x, c.y); }
        g.stroke();
        g.setLineDash([]);
        const end = hexCentre(ov.path[ov.path.length - 1]);
        g.beginPath();
        hexPath(g, end.x, end.y, HEX - 2.5);
        g.strokeStyle = '#ffffff';
        g.lineWidth = 2.2;
        g.stroke();
        // ghost of the ship at the destination
        const prev = ov.path.length > 1 ? hexCentre(ov.path[ov.path.length - 2]) : { x: sel.x, y: sel.y };
        g.save();
        g.globalAlpha = 0.45;
        g.translate(end.x, end.y);
        g.rotate(Math.atan2(end.y - prev.y, end.x - prev.x));
        g.drawImage(shipSprite(selUnit.hullId, sel.color), -sel.radius * 1.16, -sel.radius * 1.16, sel.radius * 2.32, sel.radius * 2.32);
        g.restore();
      }
    }
    if (ov.hoverHex && ov.interactive) {
      const c = hexCentre(ov.hoverHex);
      g.beginPath();
      hexPath(g, c.x, c.y, HEX - 1.5);
      g.strokeStyle = 'rgba(255,255,255,0.35)';
      g.lineWidth = 1.5;
      g.stroke();
    }
    // arcs of the enemy being aimed at
    const aimed = this.view(ov.targetId ?? ov.hoverId);
    const showAim = ov.interactive && sel && selUnit && aimed && aimed.alive && aimed.unit.side !== selUnit.side;
    if (showAim && aimed && sel) this.drawArcs(g, aimed, sel);

    // ── wrecks ──
    for (const v of this.views) if (v.wreck && !v.gone) this.drawWreck(g, v);

    // ── selection / acting rings (under the ships) ──
    if (sel && sel.alive && ov.interactive) {
      g.beginPath();
      hexPath(g, sel.x, sel.y, HEX - 1.5);
      g.strokeStyle = 'rgba(255,255,255,0.95)';
      g.lineWidth = 2.4;
      g.setLineDash([10, 6]);
      g.lineDashOffset = -t / 30;
      g.shadowColor = sel.color;
      g.shadowBlur = 12;
      g.stroke();
      g.shadowBlur = 0;
      g.setLineDash([]);
    }
    const acting = this.view(ov.actingId);
    if (acting && acting.alive) {
      g.beginPath();
      g.arc(acting.x, acting.y, acting.radius + 12, 0, TAU);
      g.strokeStyle = rgba(acting.color, 0.55 + 0.25 * Math.sin(t / 120));
      g.lineWidth = 2;
      g.stroke();
    }

    // ── ships ──
    const order = this.views.filter((v) => v.alive && !v.gone).sort((a, b) => a.y - b.y);
    for (const v of order) this.drawShip(g, v, t);

    // targetable enemies
    if (ov.interactive) {
      for (const id of ov.targetable) {
        const v = this.view(id);
        if (!v || !v.alive) continue;
        const pulse = 0.5 + 0.5 * Math.sin(t / 220);
        const r = v.radius + 13 + pulse * 2;
        g.strokeStyle = `rgba(255,94,122,${0.65 + 0.3 * pulse})`;
        g.lineWidth = 2;
        g.beginPath();
        for (let i = 0; i < 4; i++) {
          const a0 = t / 1400 + i * (TAU / 4) + 0.25;
          g.moveTo(v.x + Math.cos(a0) * r, v.y + Math.sin(a0) * r);
          g.arc(v.x, v.y, r, a0, a0 + TAU / 4 - 0.5);
        }
        g.stroke();
      }
    }
    const rh = this.view(ov.rosterHoverId);
    if (rh && !rh.gone) {
      g.beginPath();
      g.arc(rh.x, rh.y, rh.radius + 16, 0, TAU);
      g.strokeStyle = 'rgba(255,255,255,0.9)';
      g.lineWidth = 2.5;
      g.stroke();
    }

    // ── effects ──
    this.fx.draw(g);

    // ── bars, markers ──
    for (const v of order) this.drawBars(g, v);

    this.drawRangeLabels(g);

    // ── facing arrows ──
    if (sel && sel.alive && ov.interactive && selUnit) {
      for (let d = 0; d < 6; d++) {
        const a = facingAngle(d);
        const ax = sel.x + Math.cos(a) * HEX * 0.866;
        const ay = sel.y + Math.sin(a) * HEX * 0.866;
        const cur = selUnit.facing === d;
        const hot = ov.hoverFacing === d;
        g.save();
        g.translate(ax, ay);
        g.rotate(a);
        g.beginPath();
        g.arc(0, 0, 8.5, 0, TAU);
        g.fillStyle = cur ? rgba(sel.color, 0.95) : hot ? 'rgba(255,255,255,0.9)' : 'rgba(6,14,28,0.85)';
        g.fill();
        g.strokeStyle = cur || hot ? '#ffffff' : 'rgba(170,210,255,0.6)';
        g.lineWidth = 1.2;
        g.stroke();
        g.beginPath();
        g.moveTo(4.5, 0); g.lineTo(-2.5, -4); g.lineTo(-2.5, 4);
        g.closePath();
        g.fillStyle = cur ? '#04101e' : hot ? '#04101e' : 'rgba(200,225,255,0.85)';
        g.fill();
        g.restore();
      }
    }

    // ── firing line ──
    if (showAim && aimed && sel) {
      const arc = this.arcOfView(aimed, sel);
      const col = ARC_COLOR[arc];
      const a = Math.atan2(aimed.y - sel.y, aimed.x - sel.x);
      const x1 = sel.x + Math.cos(a) * (sel.radius + 4);
      const y1 = sel.y + Math.sin(a) * (sel.radius + 4);
      const x2 = aimed.x - Math.cos(a) * (aimed.radius + 10);
      const y2 = aimed.y - Math.sin(a) * (aimed.radius + 10);
      g.strokeStyle = rgba(col, 0.9);
      g.lineWidth = 2;
      g.setLineDash([9, 6]);
      g.lineDashOffset = -t / 25;
      g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
      g.setLineDash([]);
      g.fillStyle = col;
      g.beginPath();
      g.moveTo(x2 + Math.cos(a) * 8, y2 + Math.sin(a) * 8);
      g.lineTo(x2 + Math.cos(a + 2.5) * 8, y2 + Math.sin(a + 2.5) * 8);
      g.lineTo(x2 + Math.cos(a - 2.5) * 8, y2 + Math.sin(a - 2.5) * 8);
      g.closePath();
      g.fill();
    }

    this.fx.drawTexts(g, this.scale);
  }

  private arcOfView(target: UnitView, attacker: UnitView): Arc {
    const u = target.unit;
    const a = attacker.unit;
    if (u.pos.q === a.pos.q && u.pos.r === a.pos.r) return 'front';
    const ang = Math.atan2(attacker.y - target.y, attacker.x - target.x);
    const d = Math.abs(angleDiff(facingAngle(u.facing), ang));
    // same sectors as the engine: within one 60° sector of the facing = front, two = flank, three = rear
    const sector = Math.round(d / (Math.PI / 3));
    return sector <= 1 ? 'front' : sector === 2 ? 'flank' : 'rear';
  }

  private rangeLabels: { x: number; y: number; text: string; color: string }[] = [];
  private drawRangeLabels(g: CanvasRenderingContext2D): void {
    g.font = `700 9.5px Orbitron, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const l of this.rangeLabels) {
      const tw = g.measureText(l.text).width + 10;
      g.fillStyle = 'rgba(4,10,20,0.9)';
      g.fillRect(l.x - tw / 2, l.y - 7.5, tw, 15);
      g.fillStyle = l.color;
      g.fillText(l.text, l.x, l.y + 0.5);
    }
  }

  private drawRanges(g: CanvasRenderingContext2D, u: BattleUnit): void {
    const seen: number[] = [];
    const grid = this.battle.grid.cells;
    let n = 0;
    for (const w of u.weapons) {
      if (seen.includes(w.range)) continue;
      seen.push(w.range);
      const col = COLOR[w.type];
      g.strokeStyle = rgba(col, 0.75);
      g.lineWidth = 2;
      g.setLineDash(n % 2 ? [3, 5] : [10, 5]);
      g.beginPath();
      let top: { x: number; y: number } | null = null;
      for (const k of Object.keys(grid)) {
        const hx = parseKey(k);
        if (distance(hx, u.pos) > w.range) continue;
        const c = hexCentre(hx);
        for (let d = 0; d < 6; d++) {
          const nb = { q: hx.q + DIRS[d].q, r: hx.r + DIRS[d].r };
          if (distance(nb, u.pos) <= w.range || !grid[key(nb)]) continue;
          const c0 = CORNERS[d];
          const c1 = CORNERS[(d + 1) % 6];
          g.moveTo(c.x + c0.x * HEX, c.y + c0.y * HEX);
          g.lineTo(c.x + c1.x * HEX, c.y + c1.y * HEX);
          if (!top || c.y < top.y || (c.y === top.y && Math.abs(c.x - hexCentre(u.pos).x) < Math.abs(top.x - hexCentre(u.pos).x))) top = c;
        }
      }
      g.stroke();
      g.setLineDash([]);
      if (top) {
        const names = u.weapons.filter((x) => x.range === w.range).map((x) => x.type);
        this.rangeLabels.push({ x: top.x, y: top.y - HEX, text: `${[...new Set(names)].join(' + ')} range ${w.range}`.toUpperCase(), color: col });
      }
      n++;
    }
  }

  private drawArcs(g: CanvasRenderingContext2D, target: UnitView, attacker: UnitView): void {
    const hit = this.arcOfView(target, attacker);
    const f = facingAngle(target.unit.facing);
    const r0 = target.radius + 9;
    const r1 = HEX * 1.42;
    const wedge = (a0: number, a1: number, arc: Arc) => {
      const on = arc === hit;
      g.beginPath();
      g.arc(target.x, target.y, r1, f + a0, f + a1);
      g.arc(target.x, target.y, r0, f + a1, f + a0, true);
      g.closePath();
      g.fillStyle = rgba(ARC_COLOR[arc], on ? 0.34 : 0.1);
      g.fill();
      g.strokeStyle = rgba(ARC_COLOR[arc], on ? 0.95 : 0.35);
      g.lineWidth = on ? 2 : 1;
      g.stroke();
    };
    const d = Math.PI / 180;
    wedge(-90 * d, 90 * d, 'front');
    wedge(90 * d, 150 * d, 'flank');
    wedge(-150 * d, -90 * d, 'flank');
    wedge(150 * d, 210 * d, 'rear');
    const label = (ang: number, arc: Arc) => {
      const on = arc === hit;
      const rr = r1 + 9;
      const x = target.x + Math.cos(f + ang) * rr;
      const y = target.y + Math.sin(f + ang) * rr;
      const bonus = arcBonusText(arc);
      const text = `${arc.toUpperCase()}${bonus ? ' ' + bonus : ''}`;
      g.font = `700 ${on ? 10 : 8.5}px Orbitron, sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      const tw = g.measureText(text).width + 8;
      g.fillStyle = 'rgba(4,10,20,0.82)';
      g.fillRect(x - tw / 2, y - 7, tw, 14);
      g.fillStyle = rgba(ARC_COLOR[arc], on ? 1 : 0.75);
      g.fillText(text, x, y);
    };
    label(0, 'front');
    label(Math.PI, 'rear');
    label(120 * d, 'flank');
    label(-120 * d, 'flank');
  }

  private drawWreck(g: CanvasRenderingContext2D, v: UnitView): void {
    const w = v.wreck!;
    const age = (this.clock.now - w.t0) / 1000;
    const real = this.realTime / 1000;
    g.save();
    g.globalAlpha = 0.78;
    g.translate(v.x + w.dx * Math.min(1, age / 6) + Math.sin(real * 0.3 + v.phase) * 1.5, v.y + w.dy * Math.min(1, age / 6));
    g.rotate(v.angle + w.rot + w.spin * real);
    const d = v.radius * 2.1;
    g.drawImage(shipSprite(v.unit.hullId, v.color, true), -d / 2, -d / 2, d, d);
    g.restore();
  }

  private drawShip(g: CanvasRenderingContext2D, v: UnitView, t: number): void {
    const u = v.unit;
    const ov = this.ov;
    const bob = Math.sin(t / 900 + v.phase) * 1.2;
    const x = v.x;
    const y = v.y + bob;
    // base glow in the owner's colour so sides are readable at a glance
    const baseR = v.radius + 9;
    const bg = g.createRadialGradient(x, y, v.radius * 0.3, x, y, baseR + 6);
    bg.addColorStop(0, rgba(v.color, 0.22));
    bg.addColorStop(1, rgba(v.color, 0));
    g.fillStyle = bg;
    g.fillRect(x - baseR - 6, y - baseR - 6, (baseR + 6) * 2, (baseR + 6) * 2);

    const dim = ov.interactive && ov.done.has(v.id) && ov.selectedId !== v.id;
    g.save();
    g.translate(x, y);
    g.rotate(v.angle);
    g.globalAlpha = dim ? 0.62 : 1;
    const d = v.radius * 2.32; // the sprite keeps a glow margin around the hull
    g.drawImage(shipSprite(u.hullId, v.color), -d / 2, -d / 2, d, d);
    const hf = (this.clock.now - v.hitFlash) / 160;
    if (hf >= 0 && hf < 1) {
      g.globalCompositeOperation = 'lighter';
      g.globalAlpha = (1 - hf) * 0.8;
      g.drawImage(shipSprite(u.hullId, v.color), -d / 2, -d / 2, d, d);
      g.globalCompositeOperation = 'source-over';
    }
    g.restore();

    // shield bubble: bright and thick over the front arc, thin elsewhere
    if (u.maxShields > 0) {
      const frac = clamp(v.shields / u.maxShields, 0, 1);
      const R = v.radius + 7;
      const online = shieldsActive(this.battle, u);
      if (!online) {
        g.strokeStyle = 'rgba(150,160,180,0.4)';
        g.lineWidth = 1;
        g.setLineDash([3, 5]);
        g.beginPath(); g.arc(x, y, R, 0, TAU); g.stroke();
        g.setLineDash([]);
      } else if (frac > 0) {
        const shimmer = 0.85 + 0.15 * Math.sin(t / 300 + v.phase);
        const sg = g.createRadialGradient(x, y, R * 0.55, x, y, R);
        sg.addColorStop(0, rgba(COLOR.shields, 0));
        sg.addColorStop(1, rgba(COLOR.shields, 0.1 * frac + 0.03));
        g.fillStyle = sg;
        g.beginPath(); g.arc(x, y, R, 0, TAU); g.fill();
        g.strokeStyle = rgba(COLOR.shields, (0.14 + 0.2 * frac) * shimmer);
        g.lineWidth = 1;
        g.beginPath(); g.arc(x, y, R, v.angle + Math.PI / 2, v.angle + Math.PI * 1.5); g.stroke();
        g.strokeStyle = rgba(COLOR.shields, (0.4 + 0.5 * frac) * shimmer);
        g.lineWidth = 1.4 + 2 * frac;
        g.shadowColor = COLOR.shields;
        g.shadowBlur = 6;
        g.beginPath(); g.arc(x, y, R, v.angle - Math.PI / 2, v.angle + Math.PI / 2); g.stroke();
        g.shadowBlur = 0;
      }
    }
    if (v.shieldFlash) {
      const k = (this.clock.now - v.shieldFlash.t0) / 480;
      if (k >= 1 || k < 0) v.shieldFlash = null;
      else this.drawShieldFlash(g, x, y, v.radius + 8, v.shieldFlash.angle, 1 - k);
    }
  }

  /** Honeycomb flash on the side of the bubble that was hit. */
  private drawShieldFlash(g: CanvasRenderingContext2D, x: number, y: number, R: number, angle: number, a: number): void {
    g.save();
    g.globalCompositeOperation = 'lighter';
    g.strokeStyle = rgba(COLOR.shields, 0.25 * a);
    g.lineWidth = 1.5;
    g.beginPath(); g.arc(x, y, R, 0, TAU); g.stroke();
    g.fillStyle = rgba(COLOR.shields, 0.12 * a);
    g.fill();
    g.strokeStyle = `rgba(230,248,255,${0.95 * a})`;
    g.lineWidth = 3;
    g.beginPath(); g.arc(x, y, R, angle - 0.85, angle + 0.85); g.stroke();
    const cell = R * 0.17;
    g.lineWidth = 1.1;
    for (let row = 0; row < 3; row++) {
      const rr = R * (1.02 - row * 0.2);
      const step = (cell * 1.9) / rr;
      const off = row % 2 ? step / 2 : 0;
      for (let da = -1.0 + off; da <= 1.0; da += step) {
        const fall = (1 - Math.abs(da) / 1.1) * (1 - row * 0.28);
        if (fall <= 0) continue;
        const px = x + Math.cos(angle + da) * rr;
        const py = y + Math.sin(angle + da) * rr;
        g.strokeStyle = rgba('#9fe0ff', a * fall);
        g.beginPath();
        for (let i = 0; i < 6; i++) {
          const ca = angle + da + (i * Math.PI) / 3;
          const hx = px + Math.cos(ca) * cell;
          const hy = py + Math.sin(ca) * cell;
          if (i === 0) g.moveTo(hx, hy); else g.lineTo(hx, hy);
        }
        g.closePath();
        g.stroke();
      }
    }
    g.restore();
  }

  private drawBars(g: CanvasRenderingContext2D, v: UnitView): void {
    const u = v.unit;
    const w = Math.max(30, v.radius * 1.5);
    const x = v.x - w / 2;
    let y = v.y - v.radius - 15;
    const bar = (cur: number, lag: number, max: number, color: string, hgt: number) => {
      if (max <= 0) return;
      g.fillStyle = 'rgba(2,6,14,0.85)';
      g.fillRect(x - 1, y - 1, w + 2, hgt + 2);
      g.fillStyle = 'rgba(255,255,255,0.9)';
      g.fillRect(x, y, w * clamp(lag / max, 0, 1), hgt);
      g.fillStyle = color;
      g.fillRect(x, y, w * clamp(cur / max, 0, 1), hgt);
      y += hgt + 1.6;
    };
    bar(v.shields, v.lagS, u.maxShields, COLOR.shields, 3.2);
    bar(v.armour, v.lagA, u.maxArmour, COLOR.armour, 3.2);
    const hullFrac = v.hull / u.maxHull;
    bar(v.hull, v.lagH, u.maxHull, hullFrac < 0.3 ? '#ff5e7a' : hullFrac < 0.6 ? '#ffc857' : COLOR.hull, 4.2);

    // status pips under the ship: move pip + one pip per weapon (filled = ready, hollow = fired / reloading)
    const active = u.side === this.battle.activeSide;
    const pips: { color: string; on: boolean; move?: boolean; cd?: number }[] = [];
    if (u.tacticalSpeed > 0) pips.push({ color: '#e8f4ff', on: active && !u.moved, move: true });
    u.weapons.forEach((wp, i) => pips.push({ color: COLOR[wp.type], on: wp.ready === 0 && !(active && u.firedWeapons.includes(i)), cd: wp.ready }));
    const step = 7.5;
    let px = v.x - ((pips.length - 1) * step) / 2;
    const py = v.y + v.radius + 6;
    for (const p of pips) {
      g.beginPath();
      if (p.move) { g.moveTo(px + 3.4, py); g.lineTo(px - 2.6, py - 3.2); g.lineTo(px - 2.6, py + 3.2); g.closePath(); }
      else g.arc(px, py, 2.7, 0, TAU);
      g.fillStyle = p.on ? p.color : 'rgba(4,8,16,0.9)';
      g.fill();
      g.strokeStyle = p.on ? 'rgba(2,6,14,0.9)' : mix(p.color, '#000000', 0.25, 0.9);
      g.lineWidth = 1;
      g.stroke();
      px += step;
    }
  }

  // ───────────────────────────── animations ─────────────────────────────

  /** Glide a unit along a path of hexes (excluding its start), then turn to `facing`. */
  async animMove(id: Id, path: Hex[], facing: number): Promise<void> {
    const v = this.view(id);
    if (!v) return;
    if (path.length) {
      this.play('move', 0.5);
      v.thrust = true;
      for (const step of path) {
        const c = hexCentre(step);
        const x0 = v.x; const y0 = v.y;
        const a0 = v.angle;
        const da = angleDiff(a0, Math.atan2(c.y - y0, c.x - x0));
        await this.clock.tween(150, (k) => {
          v.x = lerp(x0, c.x, k);
          v.y = lerp(y0, c.y, k);
          v.angle = a0 + da * Math.min(1, k * 2.2);
        });
      }
      v.thrust = false;
    }
    await this.animTurn(id, facing);
  }

  async animTurn(id: Id, facing: number): Promise<void> {
    const v = this.view(id);
    if (!v) return;
    const a0 = v.angle;
    const da = angleDiff(a0, facingAngle(facing));
    if (Math.abs(da) < 0.01) { v.angle = facingAngle(facing); return; }
    await this.clock.tween(90 + 60 * Math.abs(da), (k) => { v.angle = a0 + da * easeInOut(k); });
    v.angle = facingAngle(facing);
  }

  /** Play several attacks, staggered so they overlap but land in the engine's order. */
  async animVolley(outcomes: AttackOutcome[]): Promise<void> {
    const jobs: Promise<void>[] = [];
    let start = 0;
    let lastImpact = -Infinity;
    for (const o of outcomes) {
      if (o.result === 'invalid') continue;
      const delay = IMPACT_DELAY[o.weaponType];
      start = Math.max(start, lastImpact + 60 - delay);
      lastImpact = start + delay;
      const at = start;
      jobs.push((async () => { await this.clock.wait(at); await this.animAttack(o); })());
      start += 150;
    }
    await Promise.all(jobs);
  }

  async animAttack(o: AttackOutcome): Promise<void> {
    const av = this.view(o.attackerId);
    const tv = this.view(o.targetId);
    if (!av || !tv) { this.onImpact(o); return; }
    // attacks are aimed at where the engine says things were
    const from = av.alive ? { x: av.x, y: av.y } : hexCentre(o.from);
    const to = hexCentre(o.to);
    const ang = Math.atan2(to.y - from.y, to.x - from.x);
    const muzzle = { x: from.x + Math.cos(ang) * (av.radius + 2), y: from.y + Math.sin(ang) * (av.radius + 2) };
    const hitsShield = o.damage.shields > 0;
    const stop = hitsShield ? tv.radius + 7 : tv.radius * 0.45;
    const impact = { x: to.x - Math.cos(ang) * stop, y: to.y - Math.sin(ang) * stop };
    const side = Math.random() < 0.5 ? 1 : -1;
    const past = {
      x: to.x + Math.cos(ang) * 110 + Math.cos(ang + Math.PI / 2) * side * (tv.radius + 16),
      y: to.y + Math.sin(ang) * 110 + Math.sin(ang + Math.PI / 2) * side * (tv.radius + 16),
    };
    const hit = o.result === 'hit';
    const fx = this.fx;
    const clock = this.clock;
    // the attacker swings toward its target only visually if it is a platform turret; ships keep their facing
    switch (o.weaponType) {
      case 'laser': {
        this.play('laser');
        const end = hit ? impact : past;
        fx.flash(muzzle.x, muzzle.y, 16, COLOR.laser, 200);
        fx.beam(muzzle.x, muzzle.y, end.x, end.y, COLOR.laser, 4.6, 340);
        if (hit) fx.flash(end.x, end.y, 20, COLOR.laser, 300);
        await clock.wait(70);
        await this.land(o, tv, ang, impact);
        if (hit) {
          for (let i = 0; i < 4; i++) {
            fx.sparks(impact.x, impact.y, ang + Math.PI, 1.1, 3, '#ffb0c0', 130, 300);
            await clock.wait(55);
          }
        } else await clock.wait(220);
        break;
      }
      case 'railgun': {
        const shots = 3;
        for (let i = 0; i < shots; i++) {
          this.play('railgun', i === 0 ? 1 : 0.45);
          const off = (i - 1) * 4;
          const sx = muzzle.x + Math.cos(ang + Math.PI / 2) * off;
          const sy = muzzle.y + Math.sin(ang + Math.PI / 2) * off;
          const end = hit ? { x: impact.x + Math.cos(ang + Math.PI / 2) * off, y: impact.y + Math.sin(ang + Math.PI / 2) * off }
            : { x: past.x + Math.cos(ang + Math.PI / 2) * off * 3, y: past.y + Math.sin(ang + Math.PI / 2) * off * 3 };
          fx.flash(sx, sy, 13, '#fff0c0', 110);
          fx.sparks(sx, sy, ang, 0.35, 4, COLOR.railgun, 240, 160);
          const tr = { k: 0, done: false, draw: (g: CanvasRenderingContext2D) => {
            const hx = lerp(sx, end.x, tr.k); const hy = lerp(sy, end.y, tr.k);
            const k0 = Math.max(0, tr.k - 0.42);
            const tx = lerp(sx, end.x, k0); const ty = lerp(sy, end.y, k0);
            g.save();
            g.globalCompositeOperation = 'lighter';
            g.lineCap = 'round';
            const grad = g.createLinearGradient(tx, ty, hx, hy);
            grad.addColorStop(0, rgba(COLOR.railgun, 0));
            grad.addColorStop(1, 'rgba(255,250,225,1)');
            g.strokeStyle = grad;
            g.lineWidth = 2.6;
            g.beginPath(); g.moveTo(tx, ty); g.lineTo(hx, hy); g.stroke();
            g.strokeStyle = rgba(COLOR.railgun, 0.35);
            g.lineWidth = 6;
            g.beginPath(); g.moveTo(tx, ty); g.lineTo(hx, hy); g.stroke();
            g.restore();
          } };
          if (!fx.muted) fx.add(tr);
          const first = i === 0;
          const job = clock.tween(110, (k) => { tr.k = k; }).then(async () => {
            tr.done = true;
            if (hit) fx.sparks(end.x, end.y, ang + Math.PI, 1.2, 6, '#ffe2a0', 200, 320);
            if (first) await this.land(o, tv, ang, impact);
          });
          if (i === shots - 1) await job; else await clock.wait(70);
        }
        await clock.wait(120);
        break;
      }
      case 'missile': {
        this.play('missile');
        const jobs: Promise<void>[] = [];
        const n = 2;
        for (let i = 0; i < n; i++) {
          const bend = (i === 0 ? 1 : -1) * (36 + Math.random() * 30);
          const end = hit ? impact : past;
          const mid = { x: (muzzle.x + end.x) / 2 + Math.cos(ang + Math.PI / 2) * bend, y: (muzzle.y + end.y) / 2 + Math.sin(ang + Math.PI / 2) * bend };
          const m = { x: muzzle.x, y: muzzle.y, a: ang, done: false, draw: (g: CanvasRenderingContext2D) => {
            g.save();
            g.translate(m.x, m.y);
            g.rotate(m.a);
            g.globalCompositeOperation = 'lighter';
            const fg = g.createRadialGradient(-6, 0, 0, -6, 0, 9);
            fg.addColorStop(0, 'rgba(255,255,255,1)');
            fg.addColorStop(0.4, rgba(COLOR.missile, 0.9));
            fg.addColorStop(1, rgba(COLOR.missile, 0));
            g.fillStyle = fg;
            g.fillRect(-16, -9, 20, 18);
            g.globalCompositeOperation = 'source-over';
            g.fillStyle = '#f2f4f8';
            g.beginPath(); g.moveTo(7, 0); g.lineTo(2, -2.4); g.lineTo(-5, -2.4); g.lineTo(-5, 2.4); g.lineTo(2, 2.4); g.closePath(); g.fill();
            g.fillStyle = COLOR.missile;
            g.fillRect(-5, -3.6, 2.5, 7.2);
            g.restore();
          } };
          if (!fx.muted) fx.add(m);
          const cut = o.result === 'intercepted' ? 0.6 + i * 0.1 : 1;
          const lead = i === 0;
          jobs.push((async () => {
            await clock.wait(i * 90);
            await clock.tween(620 * cut, (k0) => {
              const k = k0 * cut;
              const e = k * k * 0.35 + k * 0.65;
              const nx = (1 - e) * (1 - e) * muzzle.x + 2 * (1 - e) * e * mid.x + e * e * end.x;
              const ny = (1 - e) * (1 - e) * muzzle.y + 2 * (1 - e) * e * mid.y + e * e * end.y;
              if (nx !== m.x || ny !== m.y) m.a = Math.atan2(ny - m.y, nx - m.x);
              m.x = nx; m.y = ny;
              fx.spawn('smoke', m.x - Math.cos(m.a) * 6, m.y - Math.sin(m.a) * 6, (Math.random() - 0.5) * 8, (Math.random() - 0.5) * 8, 520, 2.4, '#c9ccd4', 5, 1);
              if (Math.random() < 0.5) fx.spawn('glow', m.x - Math.cos(m.a) * 7, m.y - Math.sin(m.a) * 7, 0, 0, 160, 3, '#ffb060', -6, 1);
            });
            m.done = true;
            if (o.result === 'intercepted') {
              // point-defence tracer from the target to the missile
              fx.beam(to.x, to.y, m.x, m.y, '#bff4ff', 1.1, 150);
              fx.sparks(to.x, to.y, Math.atan2(m.y - to.y, m.x - to.x), 0.2, 5, '#dffaff', 420, 140);
              fx.explosion(m.x, m.y, 0.32, '#ffd9a0');
              this.play('intercept', lead ? 1 : 0.5);
              if (lead) {
                fx.text(m.x, m.y - 12, 'SHOT DOWN', COLOR.missile, 13);
                this.onImpact(o);
              }
            } else if (hit) {
              fx.explosion(m.x, m.y, lead ? 0.75 : 0.5, COLOR.missile);
              if (lead) { this.play('explosion', 0.6); await this.land(o, tv, ang, impact); }
            } else {
              fx.smoke(m.x, m.y, 3, 4, 10, 500);
              if (lead) await this.land(o, tv, ang, impact);
            }
          })());
        }
        await Promise.all(jobs);
        await clock.wait(140);
        break;
      }
      case 'fighter': {
        this.play('fighter');
        const N = 7;
        const flak = flakReduction(this.battle, tv.unit);
        const lost = flak > 0 ? Math.max(1, Math.min(N - 1, Math.round(N * flak))) : 0;
        const perp = ang + Math.PI / 2;
        const craft = Array.from({ length: N }, (_, i) => ({
          x: from.x, y: from.y, a: ang, alive: true, off: (i - (N - 1) / 2) * 8 + (Math.random() - 0.5) * 5, lag: Math.random() * 0.3, wob: Math.random() * TAU,
        }));
        const d = { done: false, draw: (g: CanvasRenderingContext2D) => {
          g.save();
          for (const c of craft) {
            if (!c.alive) continue;
            g.save();
            g.translate(c.x, c.y);
            g.rotate(c.a);
            g.scale(1.5, 1.5);
            g.globalCompositeOperation = 'lighter';
            g.fillStyle = rgba(COLOR.fighter, 0.4);
            g.fillRect(-10, -1, 9, 2);
            g.globalCompositeOperation = 'source-over';
            g.fillStyle = '#eafff2';
            g.strokeStyle = COLOR.fighter;
            g.lineWidth = 0.8;
            g.beginPath(); g.moveTo(4, 0); g.lineTo(-3, -2.6); g.lineTo(-1.5, 0); g.lineTo(-3, 2.6); g.closePath(); g.fill(); g.stroke();
            g.restore();
          }
          g.restore();
        } };
        if (!fx.muted) fx.add(d);
        const entry = { x: to.x - Math.cos(ang) * (tv.radius + 26), y: to.y - Math.sin(ang) * (tv.radius + 26) };
        const exit = { x: to.x + Math.cos(ang) * (tv.radius + 30), y: to.y + Math.sin(ang) * (tv.radius + 30) };
        const place = (c: typeof craft[number], x: number, y: number) => {
          if (x !== c.x || y !== c.y) c.a = Math.atan2(y - c.y, x - c.x);
          c.x = x; c.y = y;
        };
        // fly out
        await clock.tween(520, (k0) => {
          for (const c of craft) {
            const k = easeInOut(clamp((k0 - c.lag) / (1 - c.lag), 0, 1));
            const sway = Math.sin(k * Math.PI) * (18 + c.off * 1.5);
            place(c, lerp(from.x, entry.x, k) + Math.cos(perp) * (c.off * k + sway * 0.4), lerp(from.y, entry.y, k) + Math.sin(perp) * (c.off * k + sway * 0.4));
          }
        });
        // flak thins the wing before the run
        if (lost > 0) {
          this.play('intercept', 0.7);
          const victims = craft.slice().sort(() => Math.random() - 0.5).slice(0, lost);
          for (const c of victims) {
            c.alive = false;
            fx.flash(c.x, c.y, 13, '#fff0b0', 180);
            fx.smoke(c.x, c.y, 2, 5, 12, 700, '#3c3f48');
            fx.sparks(c.x, c.y, 0, Math.PI, 5, '#ffd27a', 120, 260);
          }
          for (let i = 0; i < 4; i++) {
            const fa = Math.random() * TAU;
            const fr = tv.radius + 14 + Math.random() * 20;
            fx.flash(to.x + Math.cos(fa) * fr, to.y + Math.sin(fa) * fr, 10, '#ffe9a0', 160);
            fx.smoke(to.x + Math.cos(fa) * fr, to.y + Math.sin(fa) * fr, 2, 5, 8, 800, '#33363e');
          }
          fx.text(to.x, to.y - tv.radius - 30, `FLAK −${Math.round(flak * 100)}%`, COLOR.fighter, 12);
        }
        // strafing run
        let landed = false;
        let landing: Promise<void> | null = null;
        await clock.tween(380, (k) => {
          for (const c of craft) {
            if (!c.alive) continue;
            place(c, lerp(entry.x, exit.x, k) + Math.cos(perp) * (c.off + Math.sin(k * 6 + c.wob) * 3), lerp(entry.y, exit.y, k) + Math.sin(perp) * (c.off + Math.sin(k * 6 + c.wob) * 3));
            if (k < 0.5 && Math.random() < 0.3) {
              const tx = hit ? to.x + (Math.random() - 0.5) * tv.radius : to.x + Math.cos(perp) * side * (tv.radius + 14);
              const ty = hit ? to.y + (Math.random() - 0.5) * tv.radius : to.y + Math.sin(perp) * side * (tv.radius + 14);
              fx.beam(c.x, c.y, tx, ty, COLOR.fighter, 0.8, 90);
              if (hit) fx.sparks(tx, ty, ang + Math.PI, 1.4, 1, '#d8ffe8', 90, 200);
            }
          }
          if (!landed && k >= 0.45) { landed = true; landing = this.land(o, tv, ang, impact); }
        });
        if (!landed) landing = this.land(o, tv, ang, impact);
        // return to the carrier
        const starts = craft.map((c) => ({ x: c.x, y: c.y }));
        const home = av.alive ? av : from;
        await clock.tween(520, (k0) => {
          craft.forEach((c, i) => {
            if (!c.alive) return;
            const k = easeInOut(k0);
            const sway = Math.sin(k * Math.PI) * (40 + c.off * 2) * -side;
            place(c, lerp(starts[i].x, home.x, k) + Math.cos(perp) * sway, lerp(starts[i].y, home.y, k) + Math.sin(perp) * sway);
          });
        });
        d.done = true;
        if (landing) await landing;
        break;
      }
    }
  }

  /** The moment an attack arrives: apply it to the view, with all the feedback. */
  private async land(o: AttackOutcome, tv: UnitView, ang: number, at: { x: number; y: number }): Promise<void> {
    const fx = this.fx;
    const top = { x: tv.x, y: tv.y - tv.radius - 26 };
    if (o.result === 'miss') {
      this.play('miss', 0.8);
      fx.text(top.x, top.y + 8, 'MISS', '#b8c4d6', 13, 900, true, 24);
      this.onImpact(o);
      return;
    }
    if (o.result !== 'hit') { this.onImpact(o); return; }
    const dmg = o.damage;
    const size = (n: number) => 15 + Math.min(13, n / 6);
    tv.hitFlash = this.clock.now;
    if (dmg.shields > 0) {
      tv.shieldFlash = { t0: this.clock.now, angle: ang + Math.PI };
      const sx = tv.x - Math.cos(ang) * (tv.radius + 7);
      const sy = tv.y - Math.sin(ang) * (tv.radius + 7);
      fx.sparks(sx, sy, ang + Math.PI, 1.3, 6, '#bfeaff', 110, 320);
      fx.flash(sx, sy, 16, COLOR.shields, 200);
    }
    if (dmg.armour > 0) {
      fx.sparks(at.x, at.y, ang + Math.PI, 1.0, 10 + Math.min(10, Math.round(dmg.armour / 4)), '#ffa040', 210, 420);
      fx.sparks(at.x, at.y, ang + Math.PI, 1.6, 5, '#ffe0a0', 120, 300);
      fx.flash(at.x, at.y, 13, '#ffb060', 150);
    }
    if (dmg.hull > 0) {
      const hx = tv.x - Math.cos(ang) * tv.radius * 0.3;
      const hy = tv.y - Math.sin(ang) * tv.radius * 0.3;
      fx.fire(hx, hy, 8 + Math.min(10, Math.round(dmg.hull / 6)), 60, 6);
      fx.debris(hx, hy, 4 + Math.min(6, Math.round(dmg.hull / 10)), 90, mix(tv.color, '#9aa6b8', 0.6));
      fx.smoke(hx, hy, 3, 6, 16, 900);
      fx.shake(2.5 + Math.min(6, dmg.hull / 12));
    }
    // one sound per hit: the deepest layer reached
    if (dmg.hull > 0) this.play('hull_hit');
    else if (dmg.armour > 0) this.play('armour_hit');
    else this.play('shield_hit');
    // damage numbers, coloured by the layer they hit
    const parts: [number, string][] = [[dmg.shields, COLOR.shields], [dmg.armour, COLOR.armour], [dmg.hull, COLOR.hull]];
    const shown = parts.filter((p) => Math.round(p[0]) >= 1);
    shown.forEach((p, i) => {
      fx.text(top.x + (i - (shown.length - 1) / 2) * 38, top.y + 4, `−${Math.round(p[0])}`, p[1], size(p[0]), 1250);
    });
    if (shown.length === 0) fx.text(top.x, top.y + 4, '−0', '#b8c4d6', 12);
    tv.shields = Math.max(0, tv.shields - dmg.shields);
    tv.armour = Math.max(0, tv.armour - dmg.armour);
    tv.hull = Math.max(0, tv.hull - dmg.hull);
    if (o.shieldsDown) {
      tv.shields = 0;
      fx.ring(tv.x, tv.y, tv.radius + 6, tv.radius + 34, COLOR.shields, 3, 520);
      fx.sparks(tv.x, tv.y, 0, Math.PI, 14, '#bfeaff', 150, 520);
      fx.text(tv.x, tv.y + tv.radius + 26, 'SHIELDS DOWN', COLOR.shields, 12, 1400, true, -10);
    }
    this.onImpact(o);
    if (o.destroyed) await this.animDeath(tv);
  }

  private killView(v: UnitView, withWreck = true): void {
    v.alive = false;
    v.shields = 0; v.armour = 0; v.hull = 0;
    if (withWreck || !v.wreck) {
      v.wreck = { rot: (Math.random() - 0.5) * 0.8, spin: (Math.random() - 0.5) * 0.12, dx: (Math.random() - 0.5) * 12, dy: (Math.random() - 0.5) * 12, t0: this.clock.now };
    }
  }

  /** Multi-stage explosion, then a drifting wreck. */
  async animDeath(v: UnitView): Promise<void> {
    if (!v.alive) return;
    const fx = this.fx;
    const big = v.radius / 20;
    // stage 1: secondary explosions ripple across the hull
    const pops = 3 + Math.round(big);
    for (let i = 0; i < pops; i++) {
      const a = Math.random() * TAU;
      const r = Math.random() * v.radius * 0.8;
      fx.explosion(v.x + Math.cos(a) * r, v.y + Math.sin(a) * r, 0.3 + Math.random() * 0.25);
      v.hitFlash = this.clock.now;
      this.play('explosion', 0.4);
      fx.shake(3);
      await this.clock.wait(95);
    }
    // stage 2: the reactor goes
    this.play('explosion', 1);
    fx.flash(v.x, v.y, 70 * big + 40, '#ffffff', 340);
    fx.flash(v.x, v.y, 110 * big + 50, '#ffb36b', 520);
    fx.ring(v.x, v.y, 8, 90 * big + 50, '#ffe2b0', 4.5, 650);
    fx.ring(v.x, v.y, 4, 60 * big + 34, v.color, 2.5, 800);
    fx.fire(v.x, v.y, 26 + Math.round(8 * big), 150, 10 * Math.min(1.6, big));
    fx.sparks(v.x, v.y, 0, Math.PI, 30, '#ffe0a8', 300, 800);
    fx.debris(v.x, v.y, 14 + Math.round(4 * big), 150, mix(v.color, '#9aa6b8', 0.5));
    fx.smoke(v.x, v.y, 9, 14, 30, 1700, '#6a6f7a');
    fx.shake(8 + Math.min(8, big * 3));
    fx.text(v.x, v.y - v.radius - 34, 'DESTROYED', '#ff5e7a', 15, 1500);
    this.killView(v);
    this.onViewsChanged();
    await this.clock.wait(520);
  }

  /** A side's surviving ships turn tail and leave the field. */
  async animRetreat(side: SideIndex): Promise<void> {
    const dir = side === 0 ? -1 : 1;
    const vs = this.views.filter((v) => v.alive && v.unit.side === side && !v.unit.isPlatform);
    await Promise.all(vs.map((v) => this.animTurn(v.id, side === 0 ? 3 : 0)));
    const span = this.bounds.maxX - this.bounds.minX;
    const starts = vs.map((v) => v.x);
    for (const v of vs) v.thrust = true;
    this.play('move');
    await this.clock.tween(900, (k) => { vs.forEach((v, i) => { v.x = starts[i] + dir * span * 0.6 * k * k; }); });
    for (const v of vs) { v.thrust = false; v.gone = true; }
  }

  /** Units the scene still needs to look up by engine id. */
  unit(id: Id): BattleUnit | undefined { return unitById(this.battle, id); }
}
