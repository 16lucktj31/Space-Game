/** Small helpers shared by the battle-screen files. */
import type { BattleState, BattleUnit, BattleWeapon, SideIndex } from '../../core/combat';
import { HULLS } from '../../core/data/hulls';
import type { Hex, WeaponType } from '../../core/types';
import { COLOR, h } from '../dom';

/** Circumradius of a battle hex in world units. */
export const HEX = 40;
export const TAU = Math.PI * 2;
export const SQRT3 = Math.sqrt(3);

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const easeInOut = (t: number): number => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
export const easeOut = (t: number): number => 1 - (1 - t) * (1 - t);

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
export function hashHex(q: number, r: number, salt: number): number {
  let x = (Math.imul(q | 0, 374761393) + Math.imul(r | 0, 668265263) + Math.imul(salt | 0, 2147483647)) | 0;
  x = Math.imul(x ^ (x >>> 13), 1274126177);
  return (x ^ (x >>> 16)) >>> 0;
}

const rgbCache = new Map<string, [number, number, number]>();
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
export function mix(a: string, b: string, t: number, alpha = 1): string {
  const ca = rgbOf(a);
  const cb = rgbOf(b);
  const f = (i: number) => Math.round(ca[i] + (cb[i] - ca[i]) * t);
  return `rgba(${f(0)},${f(1)},${f(2)},${alpha})`;
}

export function makeCanvas(w: number, hgt: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(w));
  c.height = Math.max(1, Math.ceil(hgt));
  return c;
}

/** World-space centre of a battle hex. */
export function hexCentre(hex: Hex): { x: number; y: number } {
  return { x: HEX * (SQRT3 * hex.q + (SQRT3 / 2) * hex.r), y: HEX * 1.5 * hex.r };
}
/** Unit corner offsets of a pointy-top hex. The edge facing direction d runs from corner d to corner d+1. */
export const CORNERS: { x: number; y: number }[] = Array.from({ length: 6 }, (_, i) => {
  const a = (Math.PI / 180) * (60 * i - 30);
  return { x: Math.cos(a), y: Math.sin(a) };
});
export function hexPath(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number): void {
  ctx.moveTo(cx + CORNERS[0].x * size, cy + CORNERS[0].y * size);
  for (let i = 1; i < 6; i++) ctx.lineTo(cx + CORNERS[i].x * size, cy + CORNERS[i].y * size);
  ctx.closePath();
}
/** Screen angle (radians) of facing 0–5: 0 = east, clockwise. */
export const facingAngle = (facing: number): number => (facing * Math.PI) / 3;
/** Shortest signed difference between two angles. */
export function angleDiff(from: number, to: number): number {
  let d = (to - from) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return d;
}

// ───────────────────────────── wording ─────────────────────────────

export const WEAPON_LABEL: Record<WeaponType, string> = { laser: 'Laser', railgun: 'Railgun', missile: 'Missile', fighter: 'Fighters' };
export const WEAPON_PLURAL: Record<WeaponType, string> = { laser: 'Lasers', railgun: 'Railguns', missile: 'Missiles', fighter: 'Fighters' };
export const WEAPON_TYPES: WeaponType[] = ['laser', 'railgun', 'missile', 'fighter'];
export const weaponColor = (t: WeaponType): string => COLOR[t];
export const hullName = (u: Pick<BattleUnit, 'hullId'>): string => HULLS[u.hullId]?.name ?? u.hullId;
export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
export const pct = (n: number): string => `${Math.round(n)}%`;

/** Average damage per turn if every shot hit an undefended target. */
export const firepower = (u: BattleUnit): number =>
  u.weapons.reduce((a, w) => a + (w.damage * w.accuracy) / 100 / Math.max(1, w.cooldown), 0);

export const enemyOf = (s: SideIndex): SideIndex => (s === 0 ? 1 : 0);

/** Identical weapons on one ship, shown and fired as one group ("2× Pulse Laser"). */
export interface WeaponGroup { weapon: BattleWeapon; indices: number[] }
export function weaponGroups(u: BattleUnit): WeaponGroup[] {
  const out: WeaponGroup[] = [];
  u.weapons.forEach((w, i) => {
    const g = out.find((x) => x.weapon.componentId === w.componentId);
    if (g) g.indices.push(i);
    else out.push({ weapon: w, indices: [i] });
  });
  return out;
}

export const sideUnits = (b: BattleState, side: SideIndex): BattleUnit[] => b.units.filter((u) => u.side === side);

// ───────────────────────────── preferences ─────────────────────────────

const PREF_KEY = 'spacegame.battle';
export interface BattlePrefs { speed: 1 | 2 | 0; noEndWarn: boolean }
export function loadPrefs(): BattlePrefs {
  const p: BattlePrefs = { speed: 1, noEndWarn: false };
  try {
    const raw = localStorage.getItem(PREF_KEY);
    if (raw) {
      const s = JSON.parse(raw);
      if (s && (s.speed === 1 || s.speed === 2 || s.speed === 0)) p.speed = s.speed;
      if (s && s.noEndWarn === true) p.noEndWarn = true;
    }
  } catch { /* defaults */ }
  return p;
}
export function savePrefs(p: BattlePrefs): void {
  try { localStorage.setItem(PREF_KEY, JSON.stringify(p)); } catch { /* ignore */ }
}

// ───────────────────────────── tiny modal ─────────────────────────────

export interface ModalOptions {
  title: string;
  body: (Node | string)[];
  confirm: string;
  cancel?: string;
  danger?: boolean;
  /** adds a "don't ask again" tick; its value is passed to onConfirm */
  tick?: string;
  onConfirm: (ticked: boolean) => void;
  onCancel?: () => void;
}
export interface Modal { close(): void; confirm(): void; cancel(): void }

/** A confirm dialog that lives inside the battle screen (so it disappears with it). */
export function openModal(host: HTMLElement, o: ModalOptions): Modal {
  let tickEl: HTMLInputElement | null = null;
  const close = () => wrap.remove();
  const api: Modal = {
    close,
    confirm() { close(); o.onConfirm(!!tickEl?.checked); },
    cancel() { close(); o.onCancel?.(); },
  };
  const wrap = h('div', { class: 'bt-modal-wrap', onclick: (ev: MouseEvent) => { if (ev.target === wrap) api.cancel(); } },
    h('div', { class: 'bt-modal panel' },
      h('div', { class: 'panel-title' }, o.title),
      h('div', { class: 'panel-body col' },
        h('div', null, ...o.body),
        o.tick ? h('label', { class: 'row bt-tick' }, (tickEl = h('input', { type: 'checkbox' })), o.tick) : null,
        h('div', { class: 'row', style: 'justify-content:flex-end;margin-top:6px' },
          o.cancel === '' ? null : h('button', { class: 'btn btn-ghost', onclick: () => api.cancel() }, o.cancel ?? 'Cancel', ' ', h('span', { class: 'kbd' }, 'Esc')),
          h('button', { class: `btn ${o.danger ? 'btn-danger' : 'btn-primary'}`, onclick: () => api.confirm() }, o.confirm, ' ', h('span', { class: 'kbd' }, 'Enter')),
        ),
      ),
    ),
  );
  host.appendChild(wrap);
  return api;
}
