/** Minimal hand-built game states for the research / diplomacy / victory / save tests. */
import { BUILDING_LIST } from '../src/core/data/buildings';
import { COMPONENT_LIST } from '../src/core/data/components';
import { HULLS } from '../src/core/data/hulls';
import { key } from '../src/core/hex';
import { SAVE_VERSION } from '../src/core/types';
import type { Fleet, GameState, Hex, HullId, Personality, Player, PlayerId, StarSystem } from '../src/core/types';

export function makePlayer(id: PlayerId, personality: Personality | null): Player {
  return {
    id, name: id === 0 ? 'Terran Alliance' : `Faction ${id}`, color: '#fff', isHuman: id === 0, personality,
    alive: true, credits: 100, capitalSystemId: null,
    research: { researched: [], current: null, progress: 0, queue: [] },
    unlockedHulls: (Object.keys(HULLS) as HullId[]).filter((h) => HULLS[h].starting),
    unlockedComponents: COMPONENT_LIST.filter((c) => c.starting).map((c) => c.id),
    unlockedBuildings: BUILDING_LIST.filter((b) => b.starting).map((b) => b.id),
    unlockedProjects: [],
    designs: [
      { id: `p${id}-frigate`, owner: id, name: 'Lancer', hullId: 'frigate', weapons: ['laser_1', 'railgun_1'], utilities: ['armour_1'], builtIn: true },
      { id: `p${id}-outpost`, owner: id, name: 'Outpost Ship', hullId: 'outpost', weapons: [], utilities: [], builtIn: true },
    ],
    explored: {}, visible: {}, systemIntel: {}, contacts: [],
    lastIncome: { credits: 0, production: 0, research: 0, upkeep: 0, net: 0 },
    ai: id === 0 ? null : {},
    stats: { shipsBuilt: 0, shipsLost: 0, shipsDestroyed: 0, battlesWon: 0, battlesLost: 0 },
  };
}

/** Player 0 is the human; the rest are AIs with the given personalities. Everyone has met everyone. */
export function makeState(personalities: Personality[] = ['warlord', 'turtle'], contact = true): GameState {
  const players = [makePlayer(0, null), ...personalities.map((p, i) => makePlayer(i + 1, p))];
  if (contact) for (const p of players) p.contacts = players.filter((o) => o.id !== p.id).map((o) => o.id);
  return {
    version: SAVE_VERSION,
    settings: { seed: 'TEST-1', galaxySize: 'small', aiCount: personalities.length, difficulty: 'normal', playerName: 'Terran Alliance', playerColor: '#4db8ff', tutorial: false },
    rngState: 12345, turn: 1, phase: 'player', galaxy: { radius: 9 },
    tiles: {}, systems: {}, players, fleets: {}, ships: {}, diplomacy: {}, pendingBattles: [], events: [],
    nextId: 0, winner: null, tutorial: { step: 0, done: true }, ext: {},
  };
}

export function addSystem(state: GameState, hex: Hex, owner: PlayerId | null): StarSystem {
  state.nextId += 1;
  const id = `sys${state.nextId}`;
  const sys: StarSystem = {
    id, name: `Star ${state.nextId}`, hex: { ...hex }, starColor: '#ffd', owner,
    planets: [{ name: 'I', type: 'terran', size: 2, yields: { credits: 2, production: 2, research: 1 } }],
    colony: owner === null ? null : { buildings: [], queue: [], isCapital: false, foundedTurn: 1 },
  };
  state.systems[id] = sys;
  state.tiles[key(hex)] = { q: hex.q, r: hex.r, terrain: 'system', systemId: id };
  return sys;
}

/** A fleet of `count` ships of the owner's frigate (armed) or outpost (unarmed) design. */
export function addFleet(state: GameState, owner: PlayerId, hex: Hex, count = 1, armed = true): Fleet {
  state.nextId += 1;
  const fleet: Fleet = { id: `fl${state.nextId}`, owner, name: 'Fleet', hex: { ...hex }, shipIds: [], movesLeft: 3, path: null };
  state.fleets[fleet.id] = fleet;
  for (let i = 0; i < count; i++) {
    state.nextId += 1;
    const id = `sh${state.nextId}`;
    state.ships[id] = { id, owner, designId: armed ? `p${owner}-frigate` : `p${owner}-outpost`, name: 'Ship', hull: 60, armour: 20, fleetId: fleet.id, kills: 0 };
    fleet.shipIds.push(id);
  }
  return fleet;
}

export const eventsFor = (state: GameState, pid: PlayerId, type?: string) =>
  state.events.filter((e) => e.player === pid && (!type || e.type === type));
