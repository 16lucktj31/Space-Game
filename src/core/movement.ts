/**
 * Fleets on the galaxy map: pathfinding, moving, merge/split, claiming, black holes.
 * Owned by the GALAXY & MOVEMENT agent.
 *
 * Movement rules:
 *  - entering a tile costs rules.MOVE_COST[terrain]; black holes and off-map hexes cannot be entered;
 *  - a fleet with at least 1 move left may always enter an adjacent passable tile (movesLeft then
 *    drops to 0 if the tile costs more than it has);
 *  - fleets of players you are not at war with never block; any number of fleets may share a hex.
 */
import { resolvePendingAuto } from './combat';
import { BLACKHOLE_DAMAGE, BLACKHOLE_PULL_RANGE, MOVE_COST } from './data/rules';
import { computeStats, shipStats } from './designs';
import { atWar } from './diplomacy';
import { captureSystem, foundColony, platformCount } from './economy';
import { distance, eq, key, line, neighbors } from './hex';
import { playerBonuses } from './research';
import { addEvent, fleetsAt, getDesign, newId, systemAt } from './state';
import type { Fleet, GameState, Hex, HexKey, Id, PendingBattle, PlayerId, Ship } from './types';
import { canSeeFleet, recomputeVisibility } from './visibility';

export interface MoveResult {
  /** hexes actually entered this call, in order */
  moved: Hex[];
  /** arrived | out_of_moves (rest of path stored on fleet.path) | battle (a PendingBattle was created or auto-resolved) | blocked (no path) */
  outcome: 'arrived' | 'out_of_moves' | 'battle' | 'blocked';
  /** set when outcome === 'battle' and the battle is still pending (human involved) */
  pendingBattleId?: Id;
}

// ───────────────────────────── fleet properties ─────────────────────────────

/** Ships of the fleet that still exist. */
function shipsOf(state: GameState, fleet: Fleet): Ship[] {
  const out: Ship[] = [];
  for (const id of fleet.shipIds) {
    const s = state.ships[id];
    if (s) out.push(s);
  }
  return out;
}

/** Slowest ship's speed. 0 for an empty fleet. */
export function fleetSpeed(state: GameState, fleet: Fleet): number {
  const ships = shipsOf(state, fleet);
  if (ships.length === 0) return 0;
  let speed = Infinity;
  for (const s of ships) speed = Math.min(speed, shipStats(state, s).speed);
  return Math.max(0, speed);
}

/** Largest sensor range in the fleet (+ tech bonus). */
export function fleetSensorRange(state: GameState, fleet: Fleet): number {
  const ships = shipsOf(state, fleet);
  if (ships.length === 0) return 0;
  let range = 0;
  for (const s of ships) range = Math.max(range, shipStats(state, s).sensorRange);
  return range + playerBonuses(state, fleet.owner).sensorRange;
}

/** True if every ship in the fleet has a cloaking device. */
export function fleetCloaked(state: GameState, fleet: Fleet): boolean {
  const ships = shipsOf(state, fleet);
  return ships.length > 0 && ships.every((s) => shipStats(state, s).cloak);
}

/** True if at least one ship in the fleet carries a weapon. */
export function fleetIsArmed(state: GameState, fleet: Fleet): boolean {
  return shipsOf(state, fleet).some((s) => shipStats(state, s).weapons.length > 0);
}

/** Non-empty fleets on this hex that belong to players `pid` is at war with (whether or not pid can see them). */
export function hostileFleetsAt(state: GameState, pid: PlayerId, hex: Hex): Fleet[] {
  return fleetsAt(state, hex).filter((f) => f.owner !== pid && f.shipIds.length > 0 && atWar(state, pid, f.owner));
}

/** The pending battle this fleet is attacking in, if any. Such a fleet is committed and cannot move. */
export function pendingBattleOf(state: GameState, fleetId: Id): PendingBattle | undefined {
  return state.pendingBattles.find((b) => b.attackerFleetIds.includes(fleetId));
}

// ───────────────────────────── pathfinding ─────────────────────────────

/**
 * Cost for this player to enter a hex, from what they know: off-map = impassable, unexplored =
 * assumed open space (1), explored = the real terrain cost.
 */
function knownCost(state: GameState, pid: PlayerId, k: HexKey): number {
  const tile = state.tiles[k];
  if (!tile) return Infinity;
  if (!state.players[pid]?.explored[k]) return 1;
  return MOVE_COST[tile.terrain];
}

/** Tiny binary min-heap of [priority, tiebreak, hex]. */
type HeapItem = [number, number, Hex];
function heapPush(heap: HeapItem[], item: HeapItem): void {
  heap.push(item);
  let i = heap.length - 1;
  while (i > 0) {
    const parent = (i - 1) >> 1;
    if (heapLess(heap[parent], heap[i])) break;
    [heap[parent], heap[i]] = [heap[i], heap[parent]];
    i = parent;
  }
}
function heapPop(heap: HeapItem[]): HeapItem | undefined {
  const top = heap[0];
  const last = heap.pop();
  if (heap.length > 0 && last) {
    heap[0] = last;
    let i = 0;
    for (;;) {
      const l = i * 2 + 1;
      const r = l + 1;
      let m = i;
      if (l < heap.length && heapLess(heap[l], heap[m])) m = l;
      if (r < heap.length && heapLess(heap[r], heap[m])) m = r;
      if (m === i) break;
      [heap[m], heap[i]] = [heap[i], heap[m]];
      i = m;
    }
  }
  return top;
}
const heapLess = (a: HeapItem, b: HeapItem): boolean => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);

/** A* from one hex to another using the player's knowledge of the map. */
function pathBetween(state: GameState, pid: PlayerId, from: Hex, target: Hex): Hex[] | null {
  const targetKey = key(target);
  if (knownCost(state, pid, targetKey) === Infinity) return null;
  const startKey = key(from);
  if (startKey === targetKey) return [];

  const best: Record<HexKey, number> = { [startKey]: 0 };
  const cameFrom: Record<HexKey, HexKey> = {};
  const hexOf: Record<HexKey, Hex> = { [startKey]: from };
  const done: Record<HexKey, 1> = {};
  const heap: HeapItem[] = [];
  let counter = 0;
  heapPush(heap, [distance(from, target), counter++, from]);

  while (heap.length > 0) {
    const cur = (heapPop(heap) as HeapItem)[2];
    const curKey = key(cur);
    if (done[curKey]) continue;
    done[curKey] = 1;
    if (curKey === targetKey) {
      const path: Hex[] = [];
      for (let k = targetKey; k !== startKey; k = cameFrom[k]) path.push({ q: hexOf[k].q, r: hexOf[k].r });
      return path.reverse();
    }
    for (const next of neighbors(cur)) {
      const nk = key(next);
      if (done[nk]) continue;
      const cost = knownCost(state, pid, nk);
      if (cost === Infinity) continue;
      const g = best[curKey] + cost;
      if (best[nk] !== undefined && best[nk] <= g) continue;
      best[nk] = g;
      cameFrom[nk] = curKey;
      hexOf[nk] = next;
      // distance is an admissible heuristic because every tile costs at least 1
      heapPush(heap, [g + distance(next, target), counter++, next]);
    }
  }
  return null;
}

/** Cheapest path from the fleet's hex to target (excluding start, including target), ignoring movesLeft. null if unreachable. Only uses what the owner has explored for unexplored-terrain assumptions (unexplored = cost 1). */
export function findPath(state: GameState, fleetId: Id, target: Hex): Hex[] | null {
  const fleet = state.fleets[fleetId];
  if (!fleet || !target) return null;
  return pathBetween(state, fleet.owner, fleet.hex, target);
}

/** Does the owner know of something on this hex that would stop a move (battle or capture)? */
function knownStopAt(state: GameState, pid: PlayerId, hex: Hex): boolean {
  const sys = systemAt(state, hex);
  if (sys) {
    const knownOwner = state.players[pid]?.systemIntel[sys.id]?.owner;
    if (knownOwner !== null && knownOwner !== undefined && atWar(state, pid, knownOwner)) return true;
  }
  return hostileFleetsAt(state, pid, hex).some((f) => canSeeFleet(state, pid, f));
}

/** Hexes the fleet can reach THIS turn → movement cost. For highlighting. */
export function reachableHexes(state: GameState, fleetId: Id): Record<HexKey, number> {
  const out: Record<HexKey, number> = {};
  const fleet = state.fleets[fleetId];
  if (!fleet || fleet.shipIds.length === 0 || fleet.movesLeft < 1 || pendingBattleOf(state, fleetId)) return out;

  const startKey = key(fleet.hex);
  // most moves still left on arrival at each hex
  const left: Record<HexKey, number> = { [startKey]: fleet.movesLeft };
  let frontier: Hex[] = [fleet.hex];
  while (frontier.length > 0) {
    const nextFrontier: Hex[] = [];
    for (const cur of frontier) {
      const remaining = left[key(cur)];
      if (remaining < 1) continue;
      // a visible enemy ends the move there, so nothing beyond it is reachable through it
      if (cur !== fleet.hex && knownStopAt(state, fleet.owner, cur)) continue;
      for (const next of neighbors(cur)) {
        const nk = key(next);
        const cost = knownCost(state, fleet.owner, nk);
        if (cost === Infinity) continue;
        const after = Math.max(0, remaining - cost);
        if (left[nk] !== undefined && left[nk] >= after) continue;
        left[nk] = after;
        nextFrontier.push(next);
      }
    }
    frontier = nextFrontier;
  }
  for (const k in left) if (k !== startKey) out[k] = fleet.movesLeft - left[k];
  return out;
}

// ───────────────────────────── moving ─────────────────────────────

/** Who the mover has to fight on this hex, if anyone: the hostile player with the most ships (platforms count). */
function defenderAt(state: GameState, pid: PlayerId, hex: Hex): PlayerId | null {
  const strength: Record<number, number> = {};
  for (const f of hostileFleetsAt(state, pid, hex)) strength[f.owner] = (strength[f.owner] ?? 0) + f.shipIds.length;
  const sys = systemAt(state, hex);
  if (sys && sys.owner !== null && sys.owner !== pid && atWar(state, pid, sys.owner)) {
    const platforms = platformCount(sys);
    if (platforms > 0) strength[sys.owner] = (strength[sys.owner] ?? 0) + platforms;
  }
  let best: PlayerId | null = null;
  for (const owner in strength) {
    if (best === null || strength[owner] > strength[best]) best = Number(owner);
  }
  return best;
}

/** Queue (or immediately auto-resolve) a battle for a fleet trying to enter `hex`. */
function startBattle(state: GameState, fleet: Fleet, defender: PlayerId, hex: Hex, moved: Hex[]): MoveResult {
  fleet.movesLeft = 0;
  fleet.path = null;

  // a second fleet attacking the same hex from the same place joins the waiting battle
  let pending = state.pendingBattles.find(
    (b) => b.attacker === fleet.owner && b.defender === defender && eq(b.hex, hex) && eq(b.fromHex, fleet.hex),
  );
  if (pending) {
    pending.attackerFleetIds.push(fleet.id);
  } else {
    pending = {
      id: newId(state, 'pb'), attacker: fleet.owner, defender, attackerFleetIds: [fleet.id],
      fromHex: { q: fleet.hex.q, r: fleet.hex.r }, hex: { q: hex.q, r: hex.r },
    };
    state.pendingBattles.push(pending);
  }

  const humanInvolved = !!state.players[fleet.owner]?.isHuman || !!state.players[defender]?.isHuman;
  if (humanInvolved) {
    recomputeVisibility(state, fleet.owner);
    return { moved, outcome: 'battle', pendingBattleId: pending.id };
  }
  const pendingId = pending.id;
  resolvePendingAuto(state, pendingId);
  // the combat module removes the pending battle; make sure it can never linger and freeze the fleet
  state.pendingBattles = state.pendingBattles.filter((b) => b.id !== pendingId);
  recomputeVisibility(state);
  return { moved, outcome: 'battle' };
}

/**
 * Order a fleet to move to target. Moves as far as movesLeft allows, stores the rest in fleet.path.
 * Entering a hex holding fleets/platforms of a player the owner is at WAR with creates a battle:
 * the fleet stops on the hex before; if a human is involved a PendingBattle is queued (state.pendingBattles),
 * otherwise it is auto-resolved at once via combat.resolvePendingAuto.
 * Entering an undefended enemy system (at war) with an armed ship captures it (economy.captureSystem).
 * Always recomputes visibility for the owner.
 */
export function moveFleet(state: GameState, fleetId: Id, target: Hex): MoveResult {
  const moved: Hex[] = [];
  const fleet = state.fleets[fleetId];
  if (!fleet || !target || fleet.shipIds.length === 0) return { moved, outcome: 'blocked' };
  // committed to a battle that has not been fought yet
  if (pendingBattleOf(state, fleetId)) return { moved, outcome: 'blocked' };
  const owner = fleet.owner;

  if (eq(fleet.hex, target)) {
    fleet.path = null;
    return { moved, outcome: 'arrived' };
  }

  let path = findPath(state, fleetId, target);
  if (!path) {
    fleet.path = null;
    return { moved, outcome: 'blocked' };
  }

  const finish = (outcome: MoveResult['outcome']): MoveResult => {
    if (outcome !== 'out_of_moves') fleet.path = null;
    recomputeVisibility(state, owner);
    return { moved, outcome };
  };

  let replans = 0;
  while (path.length > 0) {
    if (fleet.movesLeft < 1) {
      fleet.path = path;
      return finish('out_of_moves');
    }
    const next = path[0];
    const tile = state.tiles[key(next)];

    // The route was planned through unexplored space and there is a black hole in the way: note it and re-plan.
    if (!tile || tile.terrain === 'blackhole') {
      state.players[owner].explored[key(next)] = 1;
      path = replans++ < 8 ? findPath(state, fleetId, target) : null;
      if (!path) return finish('blocked');
      continue;
    }

    const sys = tile.systemId ? state.systems[tile.systemId] : undefined;
    const enemySystem = !!sys && sys.owner !== null && sys.owner !== owner && atWar(state, owner, sys.owner);
    const defender = defenderAt(state, owner, next);

    if (defender !== null) {
      // unarmed fleets cannot start a fight
      if (!fleetIsArmed(state, fleet)) return finish('blocked');
      return startBattle(state, fleet, defender, next, moved);
    }
    if (enemySystem && !fleetIsArmed(state, fleet)) return finish('blocked');

    // take the step
    fleet.movesLeft = Math.max(0, fleet.movesLeft - MOVE_COST[tile.terrain]);
    fleet.hex = { q: next.q, r: next.r };
    path.shift();
    moved.push({ q: next.q, r: next.r });

    if (enemySystem && sys) {
      // undefended enemy colony: it falls to the first armed fleet that arrives
      captureSystem(state, sys.id, owner);
      recomputeVisibility(state);
    } else {
      recomputeVisibility(state, owner);
    }
  }
  return finish('arrived');
}

/** Continue stored multi-turn paths for every fleet of this player (called at the start of end-turn processing). */
export function continueFleetPaths(state: GameState, pid: PlayerId): void {
  for (const id of Object.keys(state.fleets)) {
    const fleet = state.fleets[id];
    // a battle fought by an earlier fleet may have removed this one
    if (!fleet || fleet.owner !== pid || !fleet.path) continue;
    if (fleet.path.length === 0) { fleet.path = null; continue; }
    if (fleet.movesLeft < 1) continue;
    moveFleet(state, id, fleet.path[fleet.path.length - 1]);
  }
}

/** Give every fleet of every player (or one player) its full movement points back. */
export function resetMoves(state: GameState, pid?: PlayerId): void {
  for (const id in state.fleets) {
    const fleet = state.fleets[id];
    if (pid !== undefined && fleet.owner !== pid) continue;
    fleet.movesLeft = fleetSpeed(state, fleet);
  }
}

// ───────────────────────────── creating / removing ships ─────────────────────────────

function ordinal(n: number): string {
  const rem100 = n % 100;
  if (rem100 >= 11 && rem100 <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
}

/** "1st Fleet", "2nd Fleet" … the lowest number this player is not already using. */
function nextFleetName(state: GameState, owner: PlayerId): string {
  const taken: Record<string, 1> = {};
  for (const id in state.fleets) if (state.fleets[id].owner === owner) taken[state.fleets[id].name] = 1;
  for (let n = 1; ; n++) {
    const name = `${ordinal(n)} Fleet`;
    if (!taken[name]) return name;
  }
}

function createFleet(state: GameState, owner: PlayerId, hex: Hex, movesLeft: number): Fleet {
  const fleet: Fleet = {
    id: newId(state, 'f'), owner, name: nextFleetName(state, owner),
    hex: { q: hex.q, r: hex.r }, shipIds: [], movesLeft, path: null,
  };
  state.fleets[fleet.id] = fleet;
  return fleet;
}

/** Create an empty-handed ship of this design in a NEW fleet at hex (full health). Used for starting ships and by the build queue. */
export function spawnShip(state: GameState, owner: PlayerId, designId: Id, hex: Hex): Ship {
  const design = getDesign(state, designId);
  if (!design) throw new Error(`Unknown design ${designId}`);
  const stats = computeStats(design);
  // new ships cannot move until movement points are next reset
  const fleet = createFleet(state, owner, hex, 0);
  const id = newId(state, 'sh');
  const ship: Ship = {
    id, owner, designId, name: `${design.name} ${state.nextId}`,
    hull: stats.hull, armour: stats.armour, fleetId: fleet.id, kills: 0,
  };
  state.ships[id] = ship;
  fleet.shipIds.push(id);
  return ship;
}

/** Merge fleet `fromId` into `intoId` (same owner, same hex). movesLeft becomes the lower of the two. */
export function mergeFleets(state: GameState, intoId: Id, fromId: Id): boolean {
  const into = state.fleets[intoId];
  const from = state.fleets[fromId];
  if (!into || !from || intoId === fromId) return false;
  if (into.owner !== from.owner || !eq(into.hex, from.hex)) return false;
  if (pendingBattleOf(state, intoId) || pendingBattleOf(state, fromId)) return false;
  for (const sid of from.shipIds) {
    const ship = state.ships[sid];
    if (!ship) continue;
    ship.fleetId = intoId;
    into.shipIds.push(sid);
  }
  into.movesLeft = Math.min(into.movesLeft, from.movesLeft);
  delete state.fleets[fromId];
  return true;
}

/** Move the given ships out into a new fleet on the same hex. Returns the new fleet id, or null if invalid. */
export function splitFleet(state: GameState, fleetId: Id, shipIds: Id[]): Id | null {
  const fleet = state.fleets[fleetId];
  if (!fleet || !Array.isArray(shipIds) || pendingBattleOf(state, fleetId)) return null;
  const wanted = [...new Set(shipIds)];
  // must take at least one ship and leave at least one behind
  if (wanted.length === 0 || wanted.length >= fleet.shipIds.length) return null;
  if (!wanted.every((id) => fleet.shipIds.includes(id) && state.ships[id])) return null;

  // moves already spent this turn carry over to both halves (a faster half keeps its extra speed)
  const used = Math.max(0, fleetSpeed(state, fleet) - fleet.movesLeft);
  const fresh = createFleet(state, fleet.owner, fleet.hex, 0);
  fleet.shipIds = fleet.shipIds.filter((id) => !wanted.includes(id));
  for (const id of wanted) {
    state.ships[id].fleetId = fresh.id;
    fresh.shipIds.push(id);
  }
  fresh.movesLeft = Math.max(0, fleetSpeed(state, fresh) - used);
  fleet.movesLeft = Math.max(0, fleetSpeed(state, fleet) - used);
  return fresh.id;
}

/** Remove a ship from the game (and its fleet if now empty). Does NOT touch player stats. */
export function removeShip(state: GameState, shipId: Id): void {
  const ship = state.ships[shipId];
  if (!ship) return;
  delete state.ships[shipId];
  const fleet = state.fleets[ship.fleetId];
  if (!fleet) return;
  fleet.shipIds = fleet.shipIds.filter((id) => id !== shipId);
  if (fleet.shipIds.length > 0) return;

  // the fleet is gone: forget it everywhere
  delete state.fleets[fleet.id];
  state.pendingBattles = state.pendingBattles.filter((battle) => {
    if (!battle.attackerFleetIds.includes(fleet.id)) return true;
    battle.attackerFleetIds = battle.attackerFleetIds.filter((id) => id !== fleet.id);
    // a battle that has just lost its last attacker is off
    return battle.attackerFleetIds.length > 0;
  });
}

/** Voluntarily scrap a ship. */
export function disbandShip(state: GameState, shipId: Id): void {
  const ship = state.ships[shipId];
  if (!ship) return;
  removeShip(state, shipId);
  recomputeVisibility(state, ship.owner);
}

// ───────────────────────────── claiming ─────────────────────────────

function coloniserIn(state: GameState, fleet: Fleet): Ship | undefined {
  return shipsOf(state, fleet).find((s) => shipStats(state, s).canColonise);
}

/** Can this fleet claim the system it is sitting on? (has an outpost ship, system unowned) */
export function canClaim(state: GameState, fleetId: Id): boolean {
  const fleet = state.fleets[fleetId];
  if (!fleet || !state.players[fleet.owner]?.alive) return false;
  const sys = systemAt(state, fleet.hex);
  if (!sys || sys.owner !== null) return false;
  return !!coloniserIn(state, fleet);
}

/** Use up one outpost ship to found a colony here (economy.foundColony). */
export function claimSystem(state: GameState, fleetId: Id): boolean {
  if (!canClaim(state, fleetId)) return false;
  const fleet = state.fleets[fleetId];
  const sys = systemAt(state, fleet.hex);
  const ship = coloniserIn(state, fleet);
  if (!sys || !ship) return false;
  const owner = fleet.owner;
  removeShip(state, ship.id);
  foundColony(state, sys.id, owner);
  addEvent(state, owner, 'system_claimed', `Colony founded in the ${sys.name} system.`, sys.hex);
  recomputeVisibility(state);
  return true;
}

// ───────────────────────────── black holes ─────────────────────────────

/** End-of-turn black hole effects: pull fleets within range one hex closer, damage adjacent ships. */
export function applyBlackHoles(state: GameState): void {
  const holes: Hex[] = [];
  for (const k in state.tiles) {
    const t = state.tiles[k];
    if (t.terrain === 'blackhole') holes.push({ q: t.q, r: t.r });
  }
  if (holes.length === 0) return;

  const nearestHole = (hex: Hex): { hole: Hex; dist: number } | null => {
    let best: { hole: Hex; dist: number } | null = null;
    for (const hole of holes) {
      const dist = distance(hex, hole);
      if (!best || dist < best.dist) best = { hole, dist };
    }
    return best;
  };

  let changed = false;
  for (const id of Object.keys(state.fleets)) {
    const fleet = state.fleets[id];
    if (!fleet || fleet.shipIds.length === 0) continue;
    const near = nearestHole(fleet.hex);
    if (!near || near.dist > BLACKHOLE_PULL_RANGE) continue;
    let pulled = false;

    // 1. the pull: one hex closer, unless already at the edge of the hole
    if (near.dist > 1) {
      const closer = (h: Hex): boolean => {
        const t = state.tiles[key(h)];
        return !!t && t.terrain !== 'blackhole' && distance(h, near.hole) === near.dist - 1;
      };
      const straight = line(fleet.hex, near.hole)[1];
      const dest = straight && closer(straight) ? straight : neighbors(fleet.hex).find(closer);
      if (dest) {
        // keep the fleet's destination, but re-plan the route from where it ended up
        const goal = fleet.path && fleet.path.length > 0 ? fleet.path[fleet.path.length - 1] : null;
        fleet.hex = { q: dest.q, r: dest.r };
        fleet.path = goal ? findPath(state, id, goal) : null;
        if (fleet.path && fleet.path.length === 0) fleet.path = null;
        pulled = true;
        changed = true;
      }
    }

    // 2. tidal damage for everything now next to a hole
    let lost = 0;
    let damaged = false;
    const hex = fleet.hex;
    const name = fleet.name;
    if (holes.some((hole) => distance(hex, hole) === 1)) {
      for (const ship of shipsOf(state, fleet)) {
        ship.hull -= Math.ceil(shipStats(state, ship).hull * BLACKHOLE_DAMAGE);
        damaged = true;
        if (ship.hull <= 0) {
          removeShip(state, ship.id);
          state.players[fleet.owner].stats.shipsLost += 1;
          lost += 1;
          changed = true;
        }
      }
    }

    if (!pulled && !damaged) continue;
    let text: string;
    if (lost > 0 && !state.fleets[id]) text = `${name} was destroyed by a black hole.`;
    else if (lost > 0) text = `${name} lost ${lost} ship${lost === 1 ? '' : 's'} to a black hole.`;
    else if (damaged) text = `${name} is being torn at by a black hole — move it away!`;
    else text = `${name} was pulled toward a black hole.`;
    addEvent(state, fleet.owner, 'blackhole', text, hex);
  }
  if (changed) recomputeVisibility(state);
}
