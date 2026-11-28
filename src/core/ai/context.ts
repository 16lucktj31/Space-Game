/**
 * Per-turn working data for one AI faction: caches, what it KNOWS about the map, and path-finding over
 * that knowledge. Nothing in here may read hidden information: terrain only for explored hexes,
 * system owners only through player.systemIntel, foreign fleets only through visibleForeignFleets.
 */
import { DIFFICULTY, MOVE_COST } from '../data/rules';
import { computeStats } from '../designs';
import { atWar, hasContact } from '../diplomacy';
import { playerIncome } from '../economy';
import { distance, key } from '../hex';
import { moveFleet, pendingBattleOf } from '../movement';
import { getDesign } from '../state';
import type {
  Fleet, GameState, Hex, Id, IncomeReport, Personality, Player, PlayerId, Ship, ShipStats, StarSystem,
} from '../types';
import { visibleForeignFleets } from '../visibility';
import { getMemory, type AiMemory, type FleetKind } from './memory';
import { DIFFICULTY_BEHAVIOUR, PROFILES, type DifficultyBehaviour, type Profile } from './personality';

export interface KnownSystem {
  sys: StarSystem;
  /** last known owner (null = unclaimed as far as we know) */
  owner: PlayerId | null;
  /** turn of that knowledge */
  turn: number;
}

export interface Flood { dist: Float32Array; prev: Int32Array }
export type GridName = 'war' | 'safe';

export interface Ctx {
  state: GameState;
  pid: PlayerId;
  me: Player;
  mem: AiMemory;
  pers: Personality;
  prof: Profile;
  beh: DifficultyBehaviour;
  /** how readily this AI turns on the human (rules.DIFFICULTY) */
  aggression: number;
  turn: number;
  R: number;
  W: number;
  statsCache: Map<Id, ShipStats | null>;
  mySystems: StarSystem[];
  /** every system on a hex this player has explored, with its last known owner */
  known: KnownSystem[];
  /** foreign fleets visible at the start of this AI's turn */
  foreign: Fleet[];
  /** living players we are at war with */
  enemies: PlayerId[];
  /** living players we have met */
  contacts: PlayerId[];
  income: IncomeReport;
  /** true movement cost of each hex as far as this player knows (unexplored = 1) */
  real: Float32Array;
  /** 1 where a known black hole would pull a fleet that ends its turn there */
  pull: Uint8Array;
  grids: Record<GridName, Float32Array>;
  floods: Map<string, Flood>;
  totalSystems: number;
}

const HOSTILE_COLONY_PENALTY = 25;

export function effectivePersonality(player: Player, mem: AiMemory): Personality {
  const p = player.personality ?? mem.personality;
  return p && PROFILES[p] ? p : 'coloniser';
}

export const idxOf = (ctx: Ctx, h: Hex): number => (h.q + ctx.R) * ctx.W + (h.r + ctx.R);
export const hexAt = (ctx: Ctx, i: number): Hex => ({ q: Math.floor(i / ctx.W) - ctx.R, r: (i % ctx.W) - ctx.R });
export const inGrid = (ctx: Ctx, h: Hex): boolean => Math.abs(h.q) <= ctx.R && Math.abs(h.r) <= ctx.R;

/** Stats of a design (cached for the turn). null for an unknown design. */
export function designStats(ctx: Ctx, designId: Id): ShipStats | null {
  let s = ctx.statsCache.get(designId);
  if (s === undefined) {
    s = null;
    try {
      const d = getDesign(ctx.state, designId);
      if (d) s = computeStats(d);
    } catch { s = null; }
    ctx.statsCache.set(designId, s);
  }
  return s;
}

export function shipsOf(ctx: Ctx, fleet: Fleet): Ship[] {
  const out: Ship[] = [];
  for (const id of fleet.shipIds) {
    const s = ctx.state.ships[id];
    if (s) out.push(s);
  }
  return out;
}

/** Same formula as designs.fleetPower, with cached design stats. */
export function fleetPow(ctx: Ctx, fleet: Fleet): number {
  let p = 0;
  for (const ship of shipsOf(ctx, fleet)) {
    const s = designStats(ctx, ship.designId);
    if (!s) continue;
    const max = s.hull + s.armour + s.shields;
    const cur = Math.max(0, Math.min(s.hull, ship.hull)) + Math.max(0, Math.min(s.armour, ship.armour)) + s.shields;
    p += s.power * (max > 0 ? cur / max : 1);
  }
  return p;
}

/** Fraction of hull + armour the fleet still has (1 = undamaged). */
export function fleetHealth(ctx: Ctx, fleet: Fleet): number {
  let cur = 0;
  let max = 0;
  for (const ship of shipsOf(ctx, fleet)) {
    const s = designStats(ctx, ship.designId);
    if (!s) continue;
    max += s.hull + s.armour;
    cur += Math.max(0, Math.min(s.hull, ship.hull)) + Math.max(0, Math.min(s.armour, ship.armour));
  }
  return max > 0 ? cur / max : 1;
}

export function fleetArmed(ctx: Ctx, fleet: Fleet): boolean {
  for (const ship of shipsOf(ctx, fleet)) {
    const s = designStats(ctx, ship.designId);
    if (s && s.weapons.length > 0) return true;
  }
  return false;
}

/** outpost = carries a colony ship; scout = only scout hulls; war = everything else. */
export function fleetKind(ctx: Ctx, fleet: Fleet): FleetKind {
  let allScouts = true;
  let any = false;
  for (const ship of shipsOf(ctx, fleet)) {
    const s = designStats(ctx, ship.designId);
    if (!s) continue;
    any = true;
    if (s.canColonise) return 'outpost';
    if (s.hullId !== 'scout') allScouts = false;
  }
  return any && allScouts ? 'scout' : 'war';
}

export function myFleets(ctx: Ctx): Fleet[] {
  const out: Fleet[] = [];
  for (const id in ctx.state.fleets) {
    const f = ctx.state.fleets[id];
    if (f.owner === ctx.pid && f.shipIds.length > 0) out.push(f);
  }
  return out;
}

export function refreshMySystems(ctx: Ctx): void {
  const out: StarSystem[] = [];
  for (const id in ctx.state.systems) if (ctx.state.systems[id].owner === ctx.pid) out.push(ctx.state.systems[id]);
  ctx.mySystems = out;
}

/** Distance from a hex to this player's nearest colony (99 with none). */
export function distToMine(ctx: Ctx, h: Hex): number {
  let best = 99;
  for (const s of ctx.mySystems) {
    const d = distance(s.hex, h);
    if (d < best) best = d;
  }
  return best;
}

export function buildContext(state: GameState, pid: PlayerId): Ctx {
  const me = state.players[pid];
  const mem = getMemory(me);
  const pers = effectivePersonality(me, mem);
  const R = Math.max(1, Math.floor(state.galaxy?.radius ?? 1));
  const W = 2 * R + 1;
  const diff = state.settings?.difficulty ?? 'normal';
  const ctx: Ctx = {
    state, pid, me, mem, pers, prof: PROFILES[pers],
    beh: DIFFICULTY_BEHAVIOUR[diff] ?? DIFFICULTY_BEHAVIOUR.normal,
    aggression: DIFFICULTY[diff]?.aiAggression ?? 1,
    turn: state.turn, R, W,
    statsCache: new Map(),
    mySystems: [], known: [], foreign: [], enemies: [], contacts: [],
    income: playerIncome(state, pid),
    real: new Float32Array(W * W).fill(Infinity),
    pull: new Uint8Array(W * W),
    grids: { war: new Float32Array(W * W), safe: new Float32Array(W * W) },
    floods: new Map(),
    totalSystems: Object.keys(state.systems).length,
  };
  refreshMySystems(ctx);

  for (const p of state.players) {
    if (p.id === pid || !p.alive) continue;
    if (atWar(state, pid, p.id)) ctx.enemies.push(p.id);
    if (hasContact(state, pid, p.id)) ctx.contacts.push(p.id);
  }

  // systems we know of. A colony we believed ours but no longer own was lost: we were told who took it.
  for (const id in state.systems) {
    const sys = state.systems[id];
    if (sys.owner === pid) { ctx.known.push({ sys, owner: pid, turn: state.turn }); continue; }
    if (!me.explored[key(sys.hex)]) continue;
    const intel = me.systemIntel[id];
    if (intel && intel.owner === pid) {
      me.systemIntel[id] = { owner: sys.owner, turn: state.turn };
      // its platforms died with it; whatever took it shows up in our sightings
      if (sys.owner !== null) mem.sysDef[id] = { platforms: 0, fleet: 0, turn: state.turn - 1 };
      ctx.known.push({ sys, owner: sys.owner, turn: state.turn });
      continue;
    }
    ctx.known.push({ sys, owner: intel ? intel.owner : null, turn: intel ? intel.turn : 0 });
  }

  ctx.foreign = visibleForeignFleets(state, pid);
  buildGrids(ctx);
  return ctx;
}

function buildGrids(ctx: Ctx): void {
  const { state, me, real, pull } = ctx;
  const holes: Hex[] = [];
  for (const k in state.tiles) {
    const t = state.tiles[k];
    const i = idxOf(ctx, t);
    if (!me.explored[k]) { real[i] = 1; continue; }
    real[i] = MOVE_COST[t.terrain] ?? 1;
    if (t.terrain === 'blackhole') holes.push({ q: t.q, r: t.r });
  }
  const war = ctx.grids.war;
  const safe = ctx.grids.safe;
  war.set(real);
  // known black holes: stay out of the pull zone when a detour is cheap
  for (const hole of holes) {
    for (let dq = -2; dq <= 2; dq++) {
      for (let dr = Math.max(-2, -dq - 2); dr <= Math.min(2, -dq + 2); dr++) {
        const h = { q: hole.q + dq, r: hole.r + dr };
        if (!inGrid(ctx, h)) continue;
        const i = idxOf(ctx, h);
        if (!Number.isFinite(war[i])) continue;
        const d = (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
        pull[i] = 1;
        war[i] += d <= 1 ? 30 : 10;
      }
    }
  }
  safe.set(war);
  // colonies of players we are at war with: civilians cannot enter, warships only on purpose
  for (const k of ctx.known) {
    if (k.owner === null || k.owner === ctx.pid || !ctx.enemies.includes(k.owner)) continue;
    const i = idxOf(ctx, k.sys.hex);
    safe[i] = Infinity;
    if (Number.isFinite(war[i])) war[i] += HOSTILE_COLONY_PENALTY;
  }
  // visible armed enemies: civilians keep their distance
  for (const f of ctx.foreign) {
    if (!ctx.enemies.includes(f.owner) || !fleetArmed(ctx, f)) continue;
    for (let dq = -2; dq <= 2; dq++) {
      for (let dr = Math.max(-2, -dq - 2); dr <= Math.min(2, -dq + 2); dr++) {
        const h = { q: f.hex.q + dq, r: f.hex.r + dr };
        if (!inGrid(ctx, h)) continue;
        const i = idxOf(ctx, h);
        if (!Number.isFinite(safe[i])) continue;
        const d = (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
        safe[i] = d === 0 ? Infinity : safe[i] + (d === 1 ? 14 : 6);
      }
    }
  }
}

// ───────────────────────────── path-finding ─────────────────────────────

const DQ = [1, 0, -1, -1, 0, 1];
const DR = [0, 1, 1, 0, -1, -1];

/** Dijkstra from a hex over one of the cost grids (cached for the turn). */
export function flood(ctx: Ctx, grid: GridName, from: Hex): Flood {
  const start = idxOf(ctx, from);
  const ck = `${grid}:${start}`;
  const cached = ctx.floods.get(ck);
  if (cached) return cached;
  const cost = ctx.grids[grid];
  const n = ctx.W * ctx.W;
  const dist = new Float32Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const out: Flood = { dist, prev };
  ctx.floods.set(ck, out);
  if (!inGrid(ctx, from)) return out;
  // binary heap of [dist, index] pairs stored flat
  const heapD: number[] = [0];
  const heapI: number[] = [start];
  dist[start] = 0;
  const { R, W } = ctx;
  let guard = n * 8;
  while (heapI.length > 0 && guard-- > 0) {
    // pop
    const d = heapD[0];
    const cur = heapI[0];
    const lastD = heapD.pop() as number;
    const lastI = heapI.pop() as number;
    if (heapI.length > 0) {
      heapD[0] = lastD; heapI[0] = lastI;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < heapI.length && heapD[l] < heapD[m]) m = l;
        if (r < heapI.length && heapD[r] < heapD[m]) m = r;
        if (m === i) break;
        const td = heapD[m]; heapD[m] = heapD[i]; heapD[i] = td;
        const ti = heapI[m]; heapI[m] = heapI[i]; heapI[i] = ti;
        i = m;
      }
    }
    if (d > dist[cur]) continue;
    const q = Math.floor(cur / W) - R;
    const r0 = (cur % W) - R;
    for (let k = 0; k < 6; k++) {
      const nq = q + DQ[k];
      const nr = r0 + DR[k];
      if (nq < -R || nq > R || nr < -R || nr > R) continue;
      const ni = (nq + R) * W + (nr + R);
      const c = cost[ni];
      if (!(c < Infinity)) continue;
      const nd = d + c;
      if (nd >= dist[ni]) continue;
      dist[ni] = nd;
      prev[ni] = cur;
      // push
      let i = heapI.length;
      heapD.push(nd); heapI.push(ni);
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heapD[p] <= heapD[i]) break;
        const td = heapD[p]; heapD[p] = heapD[i]; heapD[i] = td;
        const ti = heapI[p]; heapI[p] = heapI[i]; heapI[i] = ti;
        i = p;
      }
    }
  }
  return out;
}

/** Path cost from a hex to a target over a grid (Infinity if unreachable). */
export function pathCost(ctx: Ctx, grid: GridName, from: Hex, to: Hex): number {
  if (!inGrid(ctx, from) || !inGrid(ctx, to)) return Infinity;
  return flood(ctx, grid, from).dist[idxOf(ctx, to)];
}

/** Hexes from `from` (exclusive) to `to` (inclusive), or null if unreachable. */
export function pathTo(ctx: Ctx, grid: GridName, from: Hex, to: Hex): Hex[] | null {
  if (!inGrid(ctx, from) || !inGrid(ctx, to)) return null;
  const f = flood(ctx, grid, from);
  const start = idxOf(ctx, from);
  let cur = idxOf(ctx, to);
  if (cur === start) return [];
  if (!(f.dist[cur] < Infinity)) return null;
  const out: Hex[] = [];
  let guard = ctx.W * ctx.W;
  while (cur !== start && cur >= 0 && guard-- > 0) {
    out.push(hexAt(ctx, cur));
    cur = f.prev[cur];
  }
  if (cur !== start) return null;
  return out.reverse();
}

export type TravelResult = 'arrived' | 'moving' | 'battle' | 'blocked' | 'dead';

/**
 * Move a fleet toward a target along the AI's own (hazard-avoiding) route, one hex at a time through
 * movement.moveFleet so every rule (battles, captures, black holes) is applied by the engine.
 * `stopBefore` > 0 stops as soon as the fleet is within that distance of the target.
 */
export function travel(ctx: Ctx, fleet: Fleet, target: Hex, grid: GridName, stopBefore = 0): TravelResult {
  const state = ctx.state;
  const id = fleet.id;
  if (!state.fleets[id]) return 'dead';
  if (pendingBattleOf(state, id)) return 'blocked';
  if (distance(fleet.hex, target) <= stopBefore) return 'arrived';
  const path = pathTo(ctx, grid, fleet.hex, target);
  if (!path) return 'blocked';
  if (path.length === 0) return 'arrived';
  if (fleet.movesLeft < 1) return 'moving';

  // how far can we get this turn?
  let m = fleet.movesLeft;
  let stop = -1;
  for (let i = 0; i < path.length && m >= 1; i++) {
    m = Math.max(0, m - (ctx.real[idxOf(ctx, path[i])] || 1));
    stop = i;
    if (distance(path[i], target) <= stopBefore) break;
  }
  // do not end the turn inside a black hole's pull if stopping a little earlier avoids it
  if (stop < path.length - 1 && ctx.pull[idxOf(ctx, path[stop])]) {
    let s = stop;
    while (s >= 0 && ctx.pull[idxOf(ctx, path[s])]) s--;
    if (s >= 0) stop = s;
    else if (!ctx.pull[idxOf(ctx, fleet.hex)] && path.length - 1 - stop > 0) {
      // the whole reachable stretch is inside the pull zone: only go in if we can get through next turn
      let zone = 0;
      for (let i = stop + 1; i < path.length && ctx.pull[idxOf(ctx, path[i])]; i++) zone++;
      if (zone > 0 && zone >= fleet.movesLeft + 2) return 'blocked';
    }
  }

  for (let i = 0; i <= stop; i++) {
    const res = moveFleet(state, id, path[i]);
    const f = state.fleets[id];
    if (!f || f.shipIds.length === 0) return 'dead';
    if (res.outcome === 'battle') return 'battle';
    if (res.moved.length === 0) return 'blocked';
    if (f.movesLeft < 1) break;
    // the engine may have routed differently (ties); stop if we are no longer on our path
    if (f.hex.q !== path[i].q || f.hex.r !== path[i].r) break;
  }
  const f = state.fleets[id];
  if (!f) return 'dead';
  return distance(f.hex, target) <= stopBefore ? 'arrived' : 'moving';
}
