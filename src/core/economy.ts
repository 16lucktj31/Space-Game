/**
 * ECONOMY — colonies, yields, buildings, build queues, upkeep, repairs.
 * Owned by the ECONOMY & TURN agent. Rules: DESIGN.md §4.3.
 *
 * Module-private data lives in `state.ext.economy` (see EconomyExt).
 */
import { BUILDING_LIST, BUILDINGS, PROJECTS } from './data/buildings';
import {
  BASE_BUILDING_SLOTS, DIFFICULTY, REPAIR_AT_COLONY, REPAIR_AT_SHIPYARD, RUSH_COST_PER_POINT,
} from './data/rules';
import { computeStats } from './designs';
import { addAttitude } from './diplomacy';
import { removeShip, spawnShip } from './movement';
import { playerBonuses, processResearch } from './research';
import { addEvent, getDesign, newId, playerSystems, systemAt } from './state';
import { chance } from './rng';
import { checkElimination, recordProjectBuilt } from './victory';
import { recomputeVisibility } from './visibility';
import type {
  BuildingId, GameState, Id, IncomeReport, PlayerId, ProjectId, QueueItem, QueueKind, ShipDesign, ShipStats,
  StarSystem, Yields,
} from './types';

export interface BuildOption {
  kind: QueueKind;
  ref: string;
  name: string;
  cost: number;
  /** estimated turns at the colony's current production (Infinity if 0) */
  turns: number;
  description: string;
  /** false + reason when shown-but-disabled (e.g. "Needs a Shipyard", "No free building slots") */
  available: boolean;
  reason?: string;
}

// ───────────────────────────── constants ─────────────────────────────
/** Flat yields every capital colony gets on top of its planets (keeps a brand-new empire solvent). */
export const CAPITAL_YIELDS: Yields = { credits: 5, production: 3, research: 2 };
/** Fraction of a colony's production turned into credits while its queue is empty (4:1). */
export const IDLE_PRODUCTION_TO_CREDITS = 0.25;
/** A colony finishes at most this many queue items per turn from overflow. */
export const MAX_COMPLETIONS_PER_TURN = 3;
/** Longest allowed build queue. */
export const MAX_QUEUE_LENGTH = 12;
/** Chance that each non-platform building is destroyed when a colony is captured. */
export const CAPTURE_BUILDING_LOSS_CHANCE = 0.25;
/** Consecutive bankrupt turns after which a ship is scrapped every turn. */
export const BANKRUPT_TURNS_BEFORE_SCRAP = 3;

/** Module-private saved data, at state.ext.economy. */
export interface EconomyExt {
  /** consecutive turns each player ended with an empty treasury */
  bankruptTurns: Record<number, number>;
  /** megaprojects each player has completed */
  projects: Record<number, string[]>;
}

function ext(state: GameState): EconomyExt {
  let e = state.ext.economy as EconomyExt | undefined;
  if (!e) { e = { bankruptTurns: {}, projects: {} }; state.ext.economy = e; }
  if (!e.bankruptTurns) e.bankruptTurns = {};
  if (!e.projects) e.projects = {};
  return e;
}

const r1 = (n: number): number => Math.round(n * 10) / 10;
const EPS = 1e-6;

/** Has this player completed the given megaproject? */
export function hasBuiltProject(state: GameState, pid: PlayerId, projectId: string): boolean {
  const e = state.ext.economy as EconomyExt | undefined;
  return !!e?.projects?.[pid]?.includes(projectId);
}

/** Consecutive turns this player has been bankrupt (0 when solvent). */
export function bankruptTurns(state: GameState, pid: PlayerId): number {
  const e = state.ext.economy as EconomyExt | undefined;
  return e?.bankruptTurns?.[pid] ?? 0;
}

// ───────────────────────────── colonies ─────────────────────────────
/** Turn an unowned system into a colony for `owner` (empty buildings, empty queue). `capital` adds a shipyard and capital yields. */
export function foundColony(state: GameState, systemId: Id, owner: PlayerId, capital?: boolean): void {
  const sys = state.systems[systemId];
  if (!sys) return;
  sys.owner = owner;
  sys.colony = { buildings: capital ? ['shipyard'] : [], queue: [], isCapital: !!capital, foundedTurn: state.turn };
  const player = state.players[owner];
  if (capital && player) player.capitalSystemId = systemId;
}

/** Transfer a colony to a conqueror: clears the queue, destroys defence platforms and some buildings, raises events, updates attitudes, checks elimination. */
export function captureSystem(state: GameState, systemId: Id, newOwner: PlayerId): void {
  const sys = state.systems[systemId];
  if (!sys || sys.owner === newOwner) return;
  const oldOwner = sys.owner;
  if (oldOwner === null || !sys.colony) {
    foundColony(state, systemId, newOwner);
    recomputeVisibility(state);
    return;
  }
  const colony = sys.colony;
  colony.queue = [];
  colony.buildings = colony.buildings.filter((b) => {
    if (BUILDINGS[b]?.platform) return false;
    return !chance(state, CAPTURE_BUILDING_LOSS_CHANCE);
  });
  colony.isCapital = false;
  sys.owner = newOwner;
  // the loser knows who took it, even if they can no longer see the hex
  if (state.players[oldOwner]) state.players[oldOwner].systemIntel[sys.id] = { owner: newOwner, turn: state.turn };

  const loser = state.players[oldOwner];
  if (loser && loser.capitalSystemId === systemId) {
    let best: StarSystem | null = null;
    let bestScore = -1;
    for (const s of playerSystems(state, oldOwner)) {
      const y = colonyYields(state, s.id);
      const score = y.credits + y.production + y.research + (s.colony?.buildings.length ?? 0) * 0.01;
      if (score > bestScore) { best = s; bestScore = score; }
    }
    loser.capitalSystemId = best ? best.id : null;
    if (best?.colony) best.colony.isCapital = true;
  }

  const winnerName = state.players[newOwner]?.name ?? 'An unknown fleet';
  const loserName = loser?.name ?? 'the enemy';
  addEvent(state, newOwner, 'system_captured', `We captured ${sys.name} from ${loserName}.`, sys.hex);
  addEvent(state, oldOwner, 'system_lost', `${sys.name} was captured by ${winnerName}.`, sys.hex);
  addAttitude(state, oldOwner, newOwner, 'You conquered our colony', -30, 0.5);
  checkElimination(state);
  recomputeVisibility(state);
}

/** Per-turn yields of one colony after buildings, tech bonuses and difficulty modifiers. */
export function colonyYields(state: GameState, systemId: Id): Yields {
  const sys = state.systems[systemId];
  const out: Yields = { credits: 0, production: 0, research: 0 };
  if (!sys || sys.owner === null || !sys.colony) return out;
  const pct: Yields = { credits: 0, production: 0, research: 0 };
  for (const p of sys.planets) {
    out.credits += p.yields.credits; out.production += p.yields.production; out.research += p.yields.research;
  }
  if (sys.colony.isCapital) {
    out.credits += CAPITAL_YIELDS.credits; out.production += CAPITAL_YIELDS.production; out.research += CAPITAL_YIELDS.research;
  }
  for (const b of sys.colony.buildings) {
    const def = BUILDINGS[b];
    if (!def) continue;
    out.credits += def.yields?.credits ?? 0; out.production += def.yields?.production ?? 0; out.research += def.yields?.research ?? 0;
    pct.credits += def.yieldPct?.credits ?? 0; pct.production += def.yieldPct?.production ?? 0; pct.research += def.yieldPct?.research ?? 0;
  }
  const bonus = playerBonuses(state, sys.owner);
  pct.credits += bonus.creditsPct ?? 0; pct.production += bonus.productionPct ?? 0; pct.research += bonus.researchPct ?? 0;
  const owner = state.players[sys.owner];
  const mult = owner && !owner.isHuman ? (DIFFICULTY[state.settings.difficulty]?.aiYieldMult ?? 1) : 1;
  out.credits = r1(Math.max(0, out.credits * (1 + pct.credits / 100) * mult));
  out.production = r1(Math.max(0, out.production * (1 + pct.production / 100) * mult));
  out.research = r1(Math.max(0, out.research * (1 + pct.research / 100) * mult));
  return out;
}

export function maxBuildingSlots(state: GameState, system: StarSystem): number {
  let n = BASE_BUILDING_SLOTS;
  for (const p of system.planets) n += p.size;
  if (system.owner !== null) n += playerBonuses(state, system.owner).buildingSlots ?? 0;
  return n;
}

/** How many of this building the colony has built + queued. */
export function countBuilding(system: StarSystem, id: BuildingId, includeQueued?: boolean): number {
  if (!system.colony) return 0;
  let n = 0;
  for (const b of system.colony.buildings) if (b === id) n++;
  if (includeQueued) for (const q of system.colony.queue) if (q.kind === 'building' && q.ref === id) n++;
  return n;
}

/** Number of defence platforms that will fight for this system. */
export function platformCount(system: StarSystem): number {
  if (!system.colony) return 0;
  // every capital has a free "home guard" platform so a single raider cannot end a faction
  let n = system.colony.isCapital ? 1 : 0;
  for (const b of system.colony.buildings) if (BUILDINGS[b]?.platform) n++;
  return n;
}

/** Does this colony have a (built) shipyard? */
export function hasShipyard(system: StarSystem): boolean {
  return !!system.colony?.buildings.some((b) => BUILDINGS[b]?.shipyard);
}

// ───────────────────────────── upkeep & income ─────────────────────────────
/** Credits per turn this player pays for ships and buildings. */
export function playerUpkeep(state: GameState, pid: PlayerId): number {
  let total = 0;
  for (const s of playerSystems(state, pid)) {
    for (const b of s.colony?.buildings ?? []) total += BUILDINGS[b]?.upkeep ?? 0;
  }
  const cache: Record<Id, number> = {};
  for (const id in state.ships) {
    const ship = state.ships[id];
    if (ship.owner !== pid) continue;
    total += shipUpkeep(state, ship.designId, cache);
  }
  return r1(total);
}

function shipUpkeep(state: GameState, designId: Id, cache: Record<Id, number>): number {
  if (cache[designId] === undefined) {
    const d = getDesign(state, designId);
    cache[designId] = d ? computeStats(d).upkeep : 0;
  }
  return cache[designId];
}

interface Ledger {
  report: IncomeReport;
  /** production each colony gets this turn (already halved when bankrupt) */
  production: Record<Id, number>;
  bankrupt: boolean;
}

function ledger(state: GameState, pid: PlayerId): Ledger {
  const player = state.players[pid];
  const systems = playerSystems(state, pid);
  const yields = systems.map((s) => colonyYields(state, s.id));
  const upkeep = playerUpkeep(state, pid);
  let colonyCredits = 0;
  let research = 0;
  for (const y of yields) { colonyCredits += y.credits; research += y.research; }

  const tally = (halve: boolean) => {
    const production: Record<Id, number> = {};
    let total = 0;
    let converted = 0;
    systems.forEach((s, i) => {
      const p = halve ? r1(yields[i].production / 2) : yields[i].production;
      production[s.id] = p;
      total += p;
      if (!s.colony || s.colony.queue.length === 0) converted += p * IDLE_PRODUCTION_TO_CREDITS;
    });
    const credits = r1(colonyCredits + converted);
    return { production, total: r1(total), credits, net: r1(credits - upkeep) };
  };

  let t = tally(false);
  const bankrupt = !!player && player.credits + t.net < -EPS;
  if (bankrupt) t = tally(true);
  return {
    report: { credits: t.credits, production: t.total, research: r1(research), upkeep, net: t.net },
    production: t.production,
    bankrupt,
  };
}

/** Empire-wide per-turn totals (what the top bar shows). */
export function playerIncome(state: GameState, pid: PlayerId): IncomeReport {
  const p = state.players[pid];
  if (!p || !p.alive) return { credits: 0, production: 0, research: 0, upkeep: 0, net: 0 };
  return ledger(state, pid).report;
}

// ───────────────────────────── build options & queue ─────────────────────────────
function ownDesign(state: GameState, pid: PlayerId, designId: string): ShipDesign | undefined {
  return state.players[pid]?.designs.find((d) => d.id === designId);
}

/** Is a Dyson-style project already queued in any of this player's colonies (optionally ignoring one item)? */
function projectQueued(state: GameState, pid: PlayerId, ref: string, ignoreItem?: Id): boolean {
  for (const s of playerSystems(state, pid)) {
    if (s.colony?.queue.some((q) => q.kind === 'project' && q.ref === ref && q.id !== ignoreItem)) return true;
  }
  return false;
}

function costOf(state: GameState, pid: PlayerId, kind: QueueKind, ref: string): number | null {
  if (kind === 'ship') {
    const d = ownDesign(state, pid, ref);
    return d ? computeStats(d).cost : null;
  }
  if (kind === 'building') return BUILDINGS[ref]?.cost ?? null;
  return PROJECTS[ref as ProjectId]?.cost ?? null;
}

/** Why this cannot be ADDED to the queue right now (null = fine). */
function blockReason(state: GameState, sys: StarSystem, kind: QueueKind, ref: string): string | null {
  const colony = sys.colony;
  if (sys.owner === null || !colony) return 'Not a colony';
  const player = state.players[sys.owner];
  if (!player) return 'Not a colony';
  if (kind === 'ship') {
    const d = ownDesign(state, sys.owner, ref);
    if (!d) return 'Unknown design';
    if (d.retired) return 'Design retired';
    if (d.hullId === 'platform') return 'Cannot be built';
    if (!player.unlockedHulls.includes(d.hullId)) return 'Hull not researched';
    if (!hasShipyard(sys)) return 'Needs a Shipyard';
  } else if (kind === 'building') {
    const def = BUILDINGS[ref];
    if (!def) return 'Unknown building';
    if (!player.unlockedBuildings.includes(ref)) return 'Not researched';
    if (countBuilding(sys, ref, true) >= def.maxPerColony) return 'Maximum built';
    const queued = colony.queue.filter((q) => q.kind === 'building').length;
    if (colony.buildings.length + queued >= maxBuildingSlots(state, sys)) return 'No free building slots';
  } else if (kind === 'project') {
    if (!PROJECTS[ref as ProjectId]) return 'Unknown project';
    if (!player.unlockedProjects.includes(ref as ProjectId)) return 'Not researched';
    if (hasBuiltProject(state, sys.owner, ref)) return 'Already built';
    if (projectQueued(state, sys.owner, ref)) return 'Already under construction';
  } else {
    return 'Unknown item';
  }
  if (colony.queue.length >= MAX_QUEUE_LENGTH) return 'Queue is full';
  return null;
}

/** Why an item ALREADY in the queue can no longer be built (null = still valid). */
function staleReason(state: GameState, sys: StarSystem, item: QueueItem): string | null {
  const colony = sys.colony;
  if (sys.owner === null || !colony) return 'colony lost';
  if (item.kind === 'ship') {
    const d = ownDesign(state, sys.owner, item.ref);
    if (!d) return 'design no longer exists';
    if (d.retired) return 'design retired';
    if (!hasShipyard(sys)) return 'no Shipyard';
    return null;
  }
  if (item.kind === 'building') {
    const def = BUILDINGS[item.ref];
    if (!def) return 'unknown building';
    if (countBuilding(sys, item.ref) >= def.maxPerColony) return 'maximum already built';
    if (colony.buildings.length >= maxBuildingSlots(state, sys)) return 'no free building slots';
    return null;
  }
  if (item.kind === 'project') {
    if (!PROJECTS[item.ref as ProjectId]) return 'unknown project';
    if (hasBuiltProject(state, sys.owner, item.ref)) return 'already built';
    return null;
  }
  return 'unknown item';
}

/** Display name of whatever a queue item / build option refers to. */
export function queueItemName(state: GameState, kind: QueueKind, ref: string): string {
  if (kind === 'ship') return getDesign(state, ref)?.name ?? 'Unknown ship';
  if (kind === 'building') return BUILDINGS[ref]?.name ?? ref;
  return PROJECTS[ref as ProjectId]?.name ?? ref;
}

/** Turns until a queue item finishes at the colony's current production, counting the items ahead of it (Infinity if 0). */
export function queueItemTurns(state: GameState, systemId: Id, itemId: Id): number {
  const sys = state.systems[systemId];
  const queue = sys?.colony?.queue ?? [];
  const idx = queue.findIndex((q) => q.id === itemId);
  if (idx < 0) return Infinity;
  let remaining = 0;
  for (let i = 0; i <= idx; i++) remaining += Math.max(0, queue[i].cost - queue[i].progress);
  if (remaining <= EPS) return 1;
  const production = colonyYields(state, systemId).production;
  return production > 0 ? Math.ceil(remaining / production) : Infinity;
}

function describeShip(stats: ShipStats): string {
  const parts = [`Hull ${stats.hull}`];
  if (stats.armour) parts.push(`Armour ${stats.armour}`);
  if (stats.shields) parts.push(`Shields ${stats.shields}`);
  parts.push(`Speed ${stats.speed}`);
  if (stats.weapons.length) parts.push(`${stats.weapons.length} weapon${stats.weapons.length > 1 ? 's' : ''}`);
  if (stats.canColonise) parts.push('Claims systems');
  parts.push(`Upkeep ${stats.upkeep}`);
  return parts.join(' · ');
}

/** Everything this colony could queue right now (ships, buildings, projects), including disabled entries with reasons. */
export function buildOptions(state: GameState, systemId: Id): BuildOption[] {
  const sys = state.systems[systemId];
  if (!sys || sys.owner === null || !sys.colony) return [];
  const player = state.players[sys.owner];
  if (!player) return [];
  const production = colonyYields(state, systemId).production;
  const out: BuildOption[] = [];
  const push = (kind: QueueKind, ref: string, name: string, cost: number, description: string) => {
    const reason = blockReason(state, sys, kind, ref);
    const opt: BuildOption = {
      kind, ref, name, cost, description,
      turns: production > 0 ? Math.max(1, Math.ceil(cost / production)) : Infinity,
      available: reason === null,
    };
    if (reason !== null) opt.reason = reason;
    out.push(opt);
  };
  for (const d of player.designs) {
    if (d.retired || d.hullId === 'platform' || !player.unlockedHulls.includes(d.hullId)) continue;
    const stats = computeStats(d);
    push('ship', d.id, d.name, stats.cost, describeShip(stats));
  }
  for (const b of BUILDING_LIST) {
    if (!player.unlockedBuildings.includes(b.id)) continue;
    push('building', b.id, b.name, b.cost, b.description);
  }
  for (const id of player.unlockedProjects) {
    const p = PROJECTS[id];
    if (p) push('project', p.id, p.name, p.cost, p.description);
  }
  return out;
}

/** Add to the end of the colony's queue. Returns false if not allowed. */
export function enqueue(state: GameState, systemId: Id, kind: QueueKind, ref: string): boolean {
  const sys = state.systems[systemId];
  if (!sys || sys.owner === null || !sys.colony) return false;
  if (blockReason(state, sys, kind, ref) !== null) return false;
  const cost = costOf(state, sys.owner, kind, ref);
  if (cost === null) return false;
  sys.colony.queue.push({ id: newId(state, 'q'), kind, ref, progress: 0, cost });
  return true;
}

/** Remove a queue item (invested production is lost). */
export function dequeue(state: GameState, systemId: Id, itemId: Id): boolean {
  const queue = state.systems[systemId]?.colony?.queue;
  if (!queue) return false;
  const idx = queue.findIndex((q) => q.id === itemId);
  if (idx < 0) return false;
  queue.splice(idx, 1);
  return true;
}

/** Move a queue item up (-1) or down (+1). */
export function moveQueueItem(state: GameState, systemId: Id, itemId: Id, dir: -1 | 1): boolean {
  const queue = state.systems[systemId]?.colony?.queue;
  if (!queue) return false;
  const idx = queue.findIndex((q) => q.id === itemId);
  const to = idx + dir;
  if (idx < 0 || to < 0 || to >= queue.length) return false;
  [queue[idx], queue[to]] = [queue[to], queue[idx]];
  return true;
}

/** Credits needed to finish this item immediately. Infinity for megaprojects (they cannot be rushed) and unknown items. */
export function rushCost(state: GameState, systemId: Id, itemId: Id): number {
  const item = state.systems[systemId]?.colony?.queue.find((q) => q.id === itemId);
  if (!item || item.kind === 'project') return Infinity;
  return Math.max(0, Math.ceil(RUSH_COST_PER_POINT * (item.cost - item.progress) - EPS));
}

/** Pay credits to complete the item now (it is delivered immediately). */
export function rushItem(state: GameState, systemId: Id, itemId: Id): boolean {
  const sys = state.systems[systemId];
  if (!sys || sys.owner === null || !sys.colony) return false;
  const player = state.players[sys.owner];
  const idx = sys.colony.queue.findIndex((q) => q.id === itemId);
  if (!player || !player.alive || idx < 0) return false;
  const item = sys.colony.queue[idx];
  const price = rushCost(state, systemId, itemId);
  if (!Number.isFinite(price) || player.credits + EPS < price) return false;
  if (staleReason(state, sys, item) !== null) return false;
  player.credits = r1(player.credits - price);
  sys.colony.queue.splice(idx, 1);
  deliver(state, sys, item);
  recomputeVisibility(state, sys.owner);
  return true;
}

/** Hand over a finished queue item (the item must already be out of the queue). */
function deliver(state: GameState, sys: StarSystem, item: QueueItem): void {
  const owner = sys.owner;
  if (owner === null || !sys.colony) return;
  const player = state.players[owner];
  if (item.kind === 'ship') {
    spawnShip(state, owner, item.ref, sys.hex);
    player.stats.shipsBuilt += 1;
    addEvent(state, owner, 'ship_built', `${queueItemName(state, 'ship', item.ref)} built at ${sys.name}.`, sys.hex);
  } else if (item.kind === 'building') {
    sys.colony.buildings.push(item.ref);
    addEvent(state, owner, 'building_built', `${queueItemName(state, 'building', item.ref)} completed at ${sys.name}.`, sys.hex);
  } else {
    const e = ext(state);
    (e.projects[owner] ??= []).push(item.ref);
    recordProjectBuilt(state, owner, item.ref);
    addEvent(state, owner, 'project_built', `${queueItemName(state, 'project', item.ref)} completed at ${sys.name}!`, sys.hex);
  }
}

/** Pour production into a colony's queue. Returns unused points (queue ran dry) and how many items were delivered. */
function pour(state: GameState, sys: StarSystem, points: number): { leftover: number; completed: number } {
  const colony = sys.colony;
  if (!colony || sys.owner === null) return { leftover: 0, completed: 0 };
  let completed = 0;
  for (;;) {
    while (colony.queue.length > 0) {
      const why = staleReason(state, sys, colony.queue[0]);
      if (why === null) break;
      const dropped = colony.queue.shift()!;
      addEvent(state, sys.owner, 'info',
        `${queueItemName(state, dropped.kind, dropped.ref)} was removed from the queue at ${sys.name} (${why}).`, sys.hex);
    }
    const item = colony.queue[0];
    if (!item) return { leftover: points, completed };
    item.progress = r1(item.progress + points);
    points = 0;
    if (item.progress + EPS < item.cost || completed >= MAX_COMPLETIONS_PER_TURN) return { leftover: 0, completed };
    const overflow = r1(item.progress - item.cost);
    item.progress = item.cost;
    colony.queue.shift();
    deliver(state, sys, item);
    completed += 1;
    if (overflow <= 0) return { leftover: 0, completed };
    points = overflow;
  }
}

// ───────────────────────────── repairs ─────────────────────────────
function repairShips(state: GameState, pid: PlayerId): void {
  const statsCache: Record<Id, ShipStats | null> = {};
  let colonyBonus: number | null = null;
  for (const id in state.ships) {
    const ship = state.ships[id];
    if (ship.owner !== pid) continue;
    if (statsCache[ship.designId] === undefined) {
      const d = getDesign(state, ship.designId);
      statsCache[ship.designId] = d ? computeStats(d) : null;
    }
    const stats = statsCache[ship.designId];
    if (!stats) continue;
    if (ship.hull >= stats.hull && ship.armour >= stats.armour) continue;
    let rate = stats.repair;
    const fleet = state.fleets[ship.fleetId];
    const sys = fleet ? systemAt(state, fleet.hex) : undefined;
    if (sys && sys.owner === pid) {
      if (colonyBonus === null) colonyBonus = playerBonuses(state, pid).repairRate ?? 0;
      rate += (hasShipyard(sys) ? REPAIR_AT_SHIPYARD : REPAIR_AT_COLONY) + colonyBonus;
    }
    if (rate <= 0) continue;
    let amount = Math.max(1, Math.round(rate * (stats.hull + stats.armour)));
    const toHull = Math.min(amount, Math.max(0, stats.hull - ship.hull));
    ship.hull += toHull;
    amount -= toHull;
    ship.armour += Math.min(amount, Math.max(0, stats.armour - ship.armour));
  }
}

function scrapCostliestShip(state: GameState, pid: PlayerId): void {
  const cache: Record<Id, number> = {};
  let worst: Id | null = null;
  let worstUpkeep = 0;
  for (const id in state.ships) {
    const ship = state.ships[id];
    if (ship.owner !== pid) continue;
    const u = shipUpkeep(state, ship.designId, cache);
    if (u > worstUpkeep) { worst = id; worstUpkeep = u; }
  }
  if (worst === null) return;
  const ship = state.ships[worst];
  const hex = state.fleets[ship.fleetId]?.hex;
  const name = ship.name || queueItemName(state, 'ship', ship.designId);
  removeShip(state, worst);
  addEvent(state, pid, 'economy', `Unpaid crews scrapped ${name} to save upkeep.`, hex);
}

// ───────────────────────────── end of turn ─────────────────────────────
/**
 * One player's end-of-turn bookkeeping: add credits, pay upkeep (handle bankruptcy), pour production into
 * each colony's queue (completing ships/buildings/projects with events), feed research.processResearch,
 * repair ships, store player.lastIncome.
 */
export function processEconomy(state: GameState, pid: PlayerId): void {
  const player = state.players[pid];
  if (!player || !player.alive) return;
  const e = ext(state);
  const systems = playerSystems(state, pid);
  const wasIdle: Record<Id, boolean> = {};
  for (const s of systems) wasIdle[s.id] = !s.colony || s.colony.queue.length === 0;

  const { report, production, bankrupt } = ledger(state, pid);

  if (bankrupt) {
    player.credits = 0;
    e.bankruptTurns[pid] = (e.bankruptTurns[pid] ?? 0) + 1;
    addEvent(state, pid, 'economy', 'Treasury empty — production halved');
    if (e.bankruptTurns[pid] >= BANKRUPT_TURNS_BEFORE_SCRAP) scrapCostliestShip(state, pid);
  } else {
    player.credits = Math.max(0, r1(player.credits + report.net));
    e.bankruptTurns[pid] = 0;
  }

  let delivered = 0;
  let extraCredits = 0;
  for (const s of systems) {
    if (s.owner !== pid || !s.colony) continue;
    if (wasIdle[s.id]) continue; // already converted to credits in the ledger
    const res = pour(state, s, production[s.id] ?? 0);
    delivered += res.completed;
    extraCredits += res.leftover * IDLE_PRODUCTION_TO_CREDITS;
  }
  if (extraCredits > 0) player.credits = r1(player.credits + extraCredits);

  processResearch(state, pid, report.research);
  repairShips(state, pid);
  player.lastIncome = { ...report };
  if (delivered > 0) recomputeVisibility(state, pid);
}
