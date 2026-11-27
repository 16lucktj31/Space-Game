/**
 * Everything the renderer needs that is worked out from the game state once per state change
 * (never per frame): what the human knows, territory, the fog mask, fleet tokens, reachable hexes.
 */
import { HULLS } from '../../core/data/hulls';
import { MOVE_COST } from '../../core/data/rules';
import { shipStats } from '../../core/designs';
import { atWar } from '../../core/diplomacy';
import { DIRS, key, keyOf } from '../../core/hex';
import { fleetSpeed, findPath, pendingBattleOf, reachableHexes } from '../../core/movement';
import { getDesign } from '../../core/state';
import { HUMAN, type Fleet, type GameState, type Hex, type HexKey, type Id, type PlayerId } from '../../core/types';
import { visibleForeignFleets } from '../../core/visibility';
import { CORNERS, HEX, hexCentre, hexPath, makeCanvas } from './util';

export type Glyph = 'dart' | 'chevron' | 'heavy' | 'pod';

export interface Token {
  fleet: Fleet;
  own: boolean;
  color: string;
  /** hex centre, world units */
  x: number; y: number;
  /** slot offset from the hex centre in hex-radius units */
  ox: number; oy: number;
  ships: number;
  /** 0..1 hull+armour remaining */
  health: number;
  war: boolean;
  spent: boolean;
  attacking: boolean;
  /** fleets on the hex that did not get their own token (shown as "+n" on this one) */
  extra: number;
  glyph: Glyph;
}

export interface FogMask { canvas: HTMLCanvasElement; x: number; y: number; w: number; h: number }

export interface Derived {
  /** last known owner of every system on an explored hex (absent = hex not explored) */
  knownOwner: Record<Id, PlayerId | null>;
  territory: Record<HexKey, PlayerId>;
  /** owner → flat list of border segments x1,y1,x2,y2 */
  borders: Record<number, number[]>;
  fog: FogMask;
  tokens: Token[];
  tokenOf: Record<Id, Token>;
  /** hex → fleets drawn there (own + visible foreign), for tooltips and clicks */
  fleetsAt: Record<HexKey, Fleet[]>;
  reachFleet: Id | null;
  reach: Record<HexKey, number> | null;
  reachEdges: number[];
}

export interface PathPreview {
  fleetId: Id;
  target: Hex;
  /** null = no route */
  path: Hex[] | null;
  /** how many steps of `path` happen this turn */
  now: number;
  /** turns until arrival (1 = this turn) */
  turns: number;
  attack: boolean;
}

const SLOTS_OPEN: [number, number][][] = [
  [[0, 0]],
  [[-0.34, 0], [0.34, 0]],
  [[-0.36, 0.2], [0.36, 0.2], [0, -0.38]],
];
const SLOTS_SYSTEM: [number, number][][] = [
  [[0.56, -0.4]],
  [[0.56, -0.4], [-0.56, -0.4]],
  [[0.56, -0.4], [-0.56, -0.4], [0, -0.74]],
];

/** What the human believes about a system's owner: live when visible, otherwise the last sighting. */
export function knownOwnerOf(state: GameState, systemId: Id): PlayerId | null {
  const sys = state.systems[systemId];
  const me = state.players[HUMAN];
  if (!sys) return null;
  if (me.visible[key(sys.hex)]) return sys.owner;
  return me.systemIntel[systemId]?.owner ?? null;
}

function glyphOf(state: GameState, fleet: Fleet): Glyph {
  let maxSize = 0;
  let allPods = true;
  for (const id of fleet.shipIds) {
    const ship = state.ships[id];
    const d = ship && getDesign(state, ship.designId);
    if (!d) continue;
    const hull = HULLS[d.hullId];
    if (!hull?.canColonise) allPods = false;
    maxSize = Math.max(maxSize, hull?.size ?? 1);
  }
  if (allPods) return 'pod';
  return maxSize <= 1 ? 'dart' : maxSize >= 4 ? 'heavy' : 'chevron';
}

function healthOf(state: GameState, fleet: Fleet): number {
  let cur = 0;
  let max = 0;
  for (const id of fleet.shipIds) {
    const ship = state.ships[id];
    if (!ship) continue;
    const s = shipStats(state, ship);
    max += s.hull + s.armour;
    cur += Math.max(0, Math.min(s.hull, ship.hull)) + Math.max(0, Math.min(s.armour, ship.armour));
  }
  return max > 0 ? cur / max : 1;
}

function buildFog(state: GameState): FogMask {
  const me = state.players[HUMAN];
  const scale = 0.2;
  const R = state.galaxy.radius;
  const halfW = Math.sqrt(3) * HEX * (R + 2.5);
  const halfH = 1.5 * HEX * (R + 2.5);
  const w = Math.ceil(halfW * 2 * scale);
  const h = Math.ceil(halfH * 2 * scale);
  const sharp = makeCanvas(w, h);
  const g = sharp.getContext('2d')!;
  g.setTransform(scale, 0, 0, scale, halfW * scale, halfH * scale);
  // explored: lift part of the veil; visible: lift all of it
  g.fillStyle = 'rgba(0,0,0,0.3)';
  g.beginPath();
  for (const k in me.explored) {
    const t = state.tiles[k];
    if (!t || me.visible[k]) continue;
    const c = hexCentre(t.q, t.r);
    hexPath(g, c.x, c.y, HEX * 1.04);
  }
  g.fill();
  g.fillStyle = '#000';
  g.beginPath();
  for (const k in me.visible) {
    const t = state.tiles[k];
    if (!t) continue;
    const c = hexCentre(t.q, t.r);
    hexPath(g, c.x, c.y, HEX * 1.1);
  }
  g.fill();

  let out = sharp;
  const soft = makeCanvas(w, h);
  const sg = soft.getContext('2d')!;
  if ('filter' in sg) {
    sg.filter = 'blur(2.4px)';
    sg.drawImage(sharp, 0, 0);
    out = soft;
  }
  return { canvas: out, x: -halfW, y: -halfH, w: halfW * 2, h: halfH * 2 };
}

/** Outer boundary segments of a set of hexes (inset a little toward each hex centre). */
function outline(cells: Record<HexKey, unknown>, inset: number, same?: (k: HexKey, nk: HexKey) => boolean): number[] {
  const out: number[] = [];
  const size = HEX * inset;
  for (const k in cells) {
    const i = k.indexOf(',');
    const q = Number(k.slice(0, i));
    const r = Number(k.slice(i + 1));
    const c = hexCentre(q, r);
    for (let d = 0; d < 6; d++) {
      const nk = keyOf(q + DIRS[d].q, r + DIRS[d].r);
      if (nk in cells && (!same || same(k, nk))) continue;
      const a = CORNERS[d];
      const b = CORNERS[(d + 1) % 6];
      out.push(c.x + a.x * size, c.y + a.y * size, c.x + b.x * size, c.y + b.y * size);
    }
  }
  return out;
}

/** `reuseFog`: pass the previous mask when only the selection changed (the fog cannot have). */
export function buildDerived(state: GameState, selectedFleet: Id | null, reuseFog?: FogMask | null): Derived {
  const me = state.players[HUMAN];

  // ── known owners + territory ──
  const knownOwner: Record<Id, PlayerId | null> = {};
  const territory: Record<HexKey, PlayerId> = {};
  const owned: { hex: Hex; owner: PlayerId }[] = [];
  for (const id in state.systems) {
    const sys = state.systems[id];
    if (!me.explored[key(sys.hex)]) continue;
    const owner = knownOwnerOf(state, id);
    knownOwner[id] = owner;
    if (owner !== null && state.players[owner]) {
      owned.push({ hex: sys.hex, owner });
      territory[key(sys.hex)] = owner;
    }
  }
  for (const o of owned) {
    for (const d of DIRS) {
      const k = keyOf(o.hex.q + d.q, o.hex.r + d.r);
      if (state.tiles[k] && me.explored[k] && territory[k] === undefined) territory[k] = o.owner;
    }
  }
  const borders: Record<number, number[]> = {};
  const byOwner: Record<number, Record<HexKey, 1>> = {};
  for (const k in territory) (byOwner[territory[k]] ??= {})[k] = 1;
  for (const o in byOwner) borders[o] = outline(byOwner[o], 0.93);

  // ── fleet tokens ──
  const drawn: Fleet[] = [];
  for (const id in state.fleets) {
    const f = state.fleets[id];
    if (f.owner === HUMAN && f.shipIds.length > 0) drawn.push(f);
  }
  for (const f of visibleForeignFleets(state, HUMAN)) drawn.push(f);
  const fleetsAt: Record<HexKey, Fleet[]> = {};
  for (const f of drawn) (fleetsAt[key(f.hex)] ??= []).push(f);

  const tokens: Token[] = [];
  const tokenOf: Record<Id, Token> = {};
  for (const k in fleetsAt) {
    const list = fleetsAt[k];
    // the selected fleet first, then the human's, then by owner
    list.sort((a, b) => {
      const sa = a.id === selectedFleet ? 0 : a.owner === HUMAN ? 1 : 2 + a.owner;
      const sb = b.id === selectedFleet ? 0 : b.owner === HUMAN ? 1 : 2 + b.owner;
      return sa - sb || (a.id < b.id ? -1 : 1);
    });
    const shown = Math.min(3, list.length);
    const slots = (state.tiles[k]?.terrain === 'system' ? SLOTS_SYSTEM : SLOTS_OPEN)[shown - 1];
    const c = hexCentre(list[0].hex.q, list[0].hex.r);
    for (let i = 0; i < shown; i++) {
      const f = list[i];
      const own = f.owner === HUMAN;
      const token: Token = {
        fleet: f, own, color: state.players[f.owner]?.color ?? '#ffffff',
        x: c.x, y: c.y, ox: slots[i][0], oy: slots[i][1],
        ships: f.shipIds.length, health: healthOf(state, f),
        war: !own && atWar(state, HUMAN, f.owner),
        spent: own && f.movesLeft < 1,
        attacking: !!pendingBattleOf(state, f.id),
        extra: i === shown - 1 ? list.length - shown : 0,
        glyph: glyphOf(state, f),
      };
      tokens.push(token);
      tokenOf[f.id] = token;
    }
  }

  // ── reachable hexes of the selected fleet ──
  let reach: Record<HexKey, number> | null = null;
  let reachEdges: number[] = [];
  let reachFleet: Id | null = null;
  const sel = selectedFleet ? state.fleets[selectedFleet] : undefined;
  if (sel && sel.owner === HUMAN && state.phase === 'player') {
    reachFleet = sel.id;
    reach = reachableHexes(state, sel.id);
    const region: Record<HexKey, number> = { ...reach, [key(sel.hex)]: 0 };
    if (Object.keys(reach).length > 0) reachEdges = outline(region, 0.97);
  }

  return { knownOwner, territory, borders, fog: reuseFog ?? buildFog(state), tokens, tokenOf, fleetsAt, reachFleet, reach, reachEdges };
}

/** Does the human know of an enemy (at war) fleet or colony on this hex? */
export function knownEnemyAt(state: GameState, d: Derived, hex: Hex): boolean {
  const k = key(hex);
  for (const f of d.fleetsAt[k] ?? []) if (f.owner !== HUMAN && atWar(state, HUMAN, f.owner)) return true;
  const sysId = state.tiles[k]?.systemId;
  if (sysId && state.players[HUMAN].explored[k]) {
    const owner = d.knownOwner[sysId];
    if (owner !== null && owner !== undefined && owner !== HUMAN && atWar(state, HUMAN, owner)) return true;
  }
  return false;
}

/** Route preview for a move order: the path, how much of it happens this turn and the ETA. */
export function buildPreview(state: GameState, d: Derived, fleetId: Id, target: Hex): PathPreview | null {
  const fleet = state.fleets[fleetId];
  if (!fleet || fleet.owner !== HUMAN || !state.tiles[key(target)]) return null;
  if (fleet.hex.q === target.q && fleet.hex.r === target.r) return null;
  const attack = knownEnemyAt(state, d, target);
  const path = pendingBattleOf(state, fleetId) ? null : findPath(state, fleetId, target);
  if (!path || path.length === 0) return { fleetId, target, path: null, now: 0, turns: 0, attack };
  const speed = fleetSpeed(state, fleet);
  const explored = state.players[HUMAN].explored;
  let left = fleet.movesLeft;
  let turn = 1;
  let now = 0;
  for (const step of path) {
    if (left < 1) {
      if (speed < 1) return { fleetId, target, path: null, now: 0, turns: 0, attack };
      turn += 1;
      left = speed;
    }
    const k = key(step);
    const cost = explored[k] ? MOVE_COST[state.tiles[k]?.terrain ?? 'empty'] : 1;
    left = Math.max(0, left - (Number.isFinite(cost) ? cost : 1));
    if (turn === 1) now += 1;
  }
  return { fleetId, target, path, now, turns: turn, attack };
}
