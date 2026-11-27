/**
 * Shared test-state builders. Hand-builds a tiny, valid GameState without setup.ts / galaxy.ts so tests
 * do not depend on unfinished modules. Depends only on types, state.ts, hex.ts, data and designs.ts.
 *
 * Default layout (radius 4, every tile empty space except the capitals):
 *   player 0 (human) capital 'home0' at (-3,0)     player 1 (AI) capital 'home1' at (3,0)
 *   player 2 (AI)    capital 'home2' at (0,3)      player 3 (AI) capital 'home3' at (0,-3)
 * Each capital: planets worth 7 credits / 8 production / 4 research (sizes 3 + 1 → 6 building slots),
 * a shipyard, isCapital = true. No fleets unless you add them.
 */
import { BUILDING_LIST } from '../src/core/data/buildings';
import { COMPONENT_LIST } from '../src/core/data/components';
import { HULLS } from '../src/core/data/hulls';
import { AI_FACTIONS, START_CREDITS } from '../src/core/data/rules';
import { computeStats, starterDesigns } from '../src/core/designs';
import { hexesInRange, key } from '../src/core/hex';
import { hashSeed } from '../src/core/rng';
import { getDesign, newId } from '../src/core/state';
import { SAVE_VERSION } from '../src/core/types';
import type {
  BuildingId, ComponentId, Difficulty, DiploStatus, Fleet, GameState, Hex, HullId, Id, Planet, Player, PlayerId,
  Ship, ShipDesign, StarSystem, Terrain,
} from '../src/core/types';

export const CAPITAL_HEXES: Hex[] = [{ q: -3, r: 0 }, { q: 3, r: 0 }, { q: 0, r: 3 }, { q: 0, r: -3 }];

export interface TestStateOptions {
  /** total players including the human (1–4). Default 2. */
  players?: number;
  /** galaxy radius. Default 4. */
  radius?: number;
  difficulty?: Difficulty;
  seed?: string;
  /** starting credits for everyone. Default rules.START_CREDITS. */
  credits?: number;
  /** give each player a capital colony. Default true. */
  capitals?: boolean;
}

export const planet = (credits: number, production: number, research: number, size: 1 | 2 | 3 = 2, name = 'Planet'): Planet =>
  ({ name, type: 'terran', size, yields: { credits, production, research } });

/** The planets every test capital gets: 7 credits / 8 production / 4 research, sizes 3 + 1. */
export const capitalPlanets = (): Planet[] => [
  { name: 'Prime', type: 'terran', size: 3, yields: { credits: 6, production: 6, research: 4 } },
  { name: 'Rock', type: 'barren', size: 1, yields: { credits: 1, production: 2, research: 0 } },
];

export function makePlayer(id: PlayerId, credits = START_CREDITS): Player {
  const faction = AI_FACTIONS[(id - 1 + AI_FACTIONS.length) % AI_FACTIONS.length];
  const isHuman = id === 0;
  return {
    id,
    name: isHuman ? 'Terran Alliance' : faction.name,
    color: isHuman ? '#4db8ff' : faction.color,
    isHuman,
    personality: isHuman ? null : faction.personality,
    alive: true,
    credits,
    capitalSystemId: null,
    research: { researched: [], current: null, progress: 0, queue: [] },
    unlockedHulls: (Object.keys(HULLS) as HullId[]).filter((h) => HULLS[h].starting),
    unlockedComponents: COMPONENT_LIST.filter((c) => c.starting).map((c) => c.id),
    unlockedBuildings: BUILDING_LIST.filter((b) => b.starting).map((b) => b.id),
    unlockedProjects: [],
    designs: starterDesigns(id),
    explored: {},
    visible: {},
    systemIntel: {},
    contacts: [],
    lastIncome: { credits: 0, production: 0, research: 0, upkeep: 0, net: 0 },
    ai: isHuman ? null : {},
    stats: { shipsBuilt: 0, shipsLost: 0, shipsDestroyed: 0, battlesWon: 0, battlesLost: 0 },
  };
}

/** A tiny ready-to-use game: empty hex map, players with starter designs and unlocks, one capital each. */
export function makeTestState(opts: TestStateOptions = {}): GameState {
  const count = Math.max(1, Math.min(4, opts.players ?? 2));
  const radius = opts.radius ?? 4;
  const seed = opts.seed ?? 'TEST-1';
  const state: GameState = {
    version: SAVE_VERSION,
    settings: {
      seed, galaxySize: 'small', aiCount: count - 1, difficulty: opts.difficulty ?? 'normal',
      playerName: 'Terran Alliance', playerColor: '#4db8ff', tutorial: false,
    },
    rngState: hashSeed(seed),
    turn: 1,
    phase: 'player',
    galaxy: { radius },
    tiles: {},
    systems: {},
    players: [],
    fleets: {},
    ships: {},
    diplomacy: {},
    pendingBattles: [],
    events: [],
    nextId: 0,
    winner: null,
    tutorial: { step: 0, done: true },
    ext: {},
  };
  for (const h of hexesInRange({ q: 0, r: 0 }, radius)) state.tiles[key(h)] = { q: h.q, r: h.r, terrain: 'empty' };
  for (let i = 0; i < count; i++) state.players.push(makePlayer(i, opts.credits));
  if (opts.capitals !== false) {
    for (let i = 0; i < count; i++) {
      addSystem(state, CAPITAL_HEXES[i], {
        id: `home${i}`, name: `Home ${i}`, owner: i, capital: true, buildings: ['shipyard'], planets: capitalPlanets(),
      });
    }
  }
  return state;
}

export interface SystemOptions {
  id?: Id;
  name?: string;
  owner?: PlayerId | null;
  planets?: Planet[];
  buildings?: BuildingId[];
  /** marks the colony as the owner's capital (also sets player.capitalSystemId) */
  capital?: boolean;
}

/** Put a star system on the map (creating the tile if needed). Unowned unless `owner` is given. Default planets: one size-2 world, 2/3/1. */
export function addSystem(state: GameState, hex: Hex, opts: SystemOptions = {}): StarSystem {
  const id = opts.id ?? newId(state, 'sys');
  const owner = opts.owner ?? null;
  const sys: StarSystem = {
    id,
    name: opts.name ?? `System ${id}`,
    hex: { q: hex.q, r: hex.r },
    starColor: '#ffd27f',
    planets: opts.planets ?? [planet(2, 3, 1, 2)],
    owner,
    colony: owner === null ? null : { buildings: [...(opts.buildings ?? [])], queue: [], isCapital: !!opts.capital, foundedTurn: state.turn },
  };
  state.systems[id] = sys;
  state.tiles[key(hex)] = { q: hex.q, r: hex.r, terrain: 'system', systemId: id };
  if (owner !== null && opts.capital) state.players[owner].capitalSystemId = id;
  return sys;
}

/** Change a tile's terrain (creating it if needed). Not for 'system' — use addSystem. */
export function setTerrain(state: GameState, hex: Hex, terrain: Exclude<Terrain, 'system'>): void {
  state.tiles[key(hex)] = { q: hex.q, r: hex.r, terrain };
}

/** Add one full-health ship of a design to an existing fleet. */
export function addShip(state: GameState, fleet: Fleet, designId: Id): Ship {
  const design = getDesign(state, designId);
  if (!design) throw new Error(`addShip: unknown design ${designId}`);
  const stats = computeStats(design);
  const ship: Ship = {
    id: newId(state, 'ship'), owner: fleet.owner, designId, name: design.name,
    hull: stats.hull, armour: stats.armour, fleetId: fleet.id, kills: 0,
  };
  state.ships[ship.id] = ship;
  fleet.shipIds.push(ship.id);
  return ship;
}

/** Create a fleet of full-health ships (one per design id) at a hex. movesLeft = slowest ship's speed. */
export function addFleet(state: GameState, owner: PlayerId, hex: Hex, designIds: Id[]): Fleet {
  const fleet: Fleet = {
    id: newId(state, 'fleet'), owner, name: `Fleet ${state.nextId}`, hex: { q: hex.q, r: hex.r },
    shipIds: [], movesLeft: 0, path: null,
  };
  state.fleets[fleet.id] = fleet;
  let speed = Infinity;
  for (const d of designIds) {
    const ship = addShip(state, fleet, d);
    speed = Math.min(speed, computeStats(getDesign(state, ship.designId)!).speed);
  }
  fleet.movesLeft = Number.isFinite(speed) ? speed : 0;
  return fleet;
}

/** Ships of a fleet, in order. */
export const shipsOf = (state: GameState, fleet: Fleet): Ship[] => fleet.shipIds.map((id) => state.ships[id]);

/** Add a custom design straight onto a player (no validation, hull/components are unlocked for them). */
export function addDesign(
  state: GameState, pid: PlayerId, id: Id, hullId: HullId, weapons: ComponentId[] = [], utilities: ComponentId[] = [],
): ShipDesign {
  const p = state.players[pid];
  const design: ShipDesign = { id, owner: pid, name: id, hullId, weapons, utilities };
  p.designs.push(design);
  if (!p.unlockedHulls.includes(hullId)) p.unlockedHulls.push(hullId);
  for (const c of [...weapons, ...utilities]) if (!p.unlockedComponents.includes(c)) p.unlockedComponents.push(c);
  return design;
}

/** Set the diplomatic status between two players directly (same "lo-hi" key as diplomacy.pairKey). */
export function setStatus(state: GameState, a: PlayerId, b: PlayerId, status: DiploStatus): void {
  const k = a < b ? `${a}-${b}` : `${b}-${a}`;
  const rel = state.diplomacy[k] ?? { status, since: state.turn, modifiers: {} };
  rel.status = status;
  rel.since = state.turn;
  state.diplomacy[k] = rel;
}
export const setWar = (state: GameState, a: PlayerId, b: PlayerId): void => setStatus(state, a, b, 'war');
