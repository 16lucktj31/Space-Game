import { beforeEach, describe, expect, it, vi } from 'vitest';

// Other agents' modules are replaced with the smallest thing that honours their documented contract.
vi.mock('../src/core/combat', () => ({
  resolvePendingAuto: vi.fn((state: GameState, pendingId: string) => {
    state.pendingBattles = state.pendingBattles.filter((b) => b.id !== pendingId);
    return { pendingId };
  }),
}));
vi.mock('../src/core/economy', () => ({
  foundColony: vi.fn((state: GameState, systemId: string, owner: number, capital?: boolean) => {
    const sys = state.systems[systemId];
    sys.owner = owner;
    sys.colony = { buildings: capital ? ['shipyard'] : [], queue: [], isCapital: !!capital, foundedTurn: state.turn };
  }),
  captureSystem: vi.fn((state: GameState, systemId: string, owner: number) => {
    state.systems[systemId].owner = owner;
  }),
  platformCount: (sys: StarSystem) => (sys.colony?.buildings ?? []).filter((b) => b === 'defence_platform').length,
}));

import { resolvePendingAuto } from '../src/core/combat';
import { BLACKHOLE_DAMAGE } from '../src/core/data/rules';
import { computeStats, starterDesigns } from '../src/core/designs';
import { pairKey } from '../src/core/diplomacy';
import { captureSystem, foundColony } from '../src/core/economy';
import { distance, hexesInRange, key } from '../src/core/hex';
import {
  applyBlackHoles, canClaim, claimSystem, continueFleetPaths, disbandShip, findPath, fleetCloaked, fleetIsArmed,
  fleetSensorRange, fleetSpeed, hostileFleetsAt, mergeFleets, moveFleet, reachableHexes, removeShip, resetMoves,
  spawnShip, splitFleet,
} from '../src/core/movement';
import type { Fleet, GameState, Hex, Player, StarSystem, Terrain } from '../src/core/types';
import { isExplored, isVisible } from '../src/core/visibility';

// ───────── a small hand-made state: an empty hexagon map ─────────
function makePlayer(id: number): Player {
  return {
    id, name: id === 0 ? 'Humans' : `Faction ${id}`, color: '#fff', isHuman: id === 0, personality: id === 0 ? null : 'warlord',
    alive: true, credits: 100, capitalSystemId: null,
    research: { researched: [], current: null, progress: 0, queue: [] },
    unlockedHulls: [], unlockedComponents: [], unlockedBuildings: [], unlockedProjects: [],
    designs: [
      ...starterDesigns(id),
      { id: `p${id}-cloak`, owner: id, name: 'Ghost', hullId: 'scout', weapons: [], utilities: ['cloak_1'] },
    ],
    explored: {}, visible: {}, systemIntel: {}, contacts: [],
    lastIncome: { credits: 0, production: 0, research: 0, upkeep: 0, net: 0 },
    ai: id === 0 ? null : {},
    stats: { shipsBuilt: 0, shipsLost: 0, shipsDestroyed: 0, battlesWon: 0, battlesLost: 0 },
  };
}

/** Everything explored by everyone unless `explored` is false. */
function makeState(radius = 8, explored = true): GameState {
  const state: GameState = {
    version: 1,
    settings: { seed: 't', galaxySize: 'small', aiCount: 2, difficulty: 'normal', playerName: 'Humans', playerColor: '#fff', tutorial: false },
    rngState: 1, turn: 1, phase: 'player', galaxy: { radius }, tiles: {}, systems: {},
    players: [makePlayer(0), makePlayer(1), makePlayer(2)],
    fleets: {}, ships: {}, diplomacy: {}, pendingBattles: [], events: [], nextId: 0, winner: null,
    tutorial: { step: 0, done: true }, ext: {},
  };
  for (const h of hexesInRange({ q: 0, r: 0 }, radius)) {
    state.tiles[key(h)] = { q: h.q, r: h.r, terrain: 'empty' };
    if (explored) for (const p of state.players) p.explored[key(h)] = 1;
  }
  return state;
}

const H = (q: number, r: number): Hex => ({ q, r });
const setTerrain = (s: GameState, hex: Hex, terrain: Terrain): void => { s.tiles[key(hex)].terrain = terrain; };

/** One fleet holding one ship per design name ('scout' | 'frigate' | 'outpost' | 'cloak'), with full moves. */
function addFleet(s: GameState, owner: number, hex: Hex, designs: string[] = ['scout']): Fleet {
  const first = spawnShip(s, owner, `p${owner}-${designs[0]}`, hex);
  for (const d of designs.slice(1)) mergeFleets(s, first.fleetId, spawnShip(s, owner, `p${owner}-${d}`, hex).fleetId);
  const fleet = s.fleets[first.fleetId];
  fleet.movesLeft = fleetSpeed(s, fleet);
  return fleet;
}

function addSystem(s: GameState, hex: Hex, owner: number | null, buildings: string[] = []): StarSystem {
  const id = `s${Object.keys(s.systems).length + 1}`;
  s.systems[id] = {
    id, name: `Sys ${id}`, hex, starColor: '#fff', planets: [], owner,
    colony: owner === null ? null : { buildings, queue: [], isCapital: false, foundedTurn: 1 },
  };
  s.tiles[key(hex)].terrain = 'system';
  s.tiles[key(hex)].systemId = id;
  return s.systems[id];
}

const war = (s: GameState, a: number, b: number): void => {
  s.diplomacy[pairKey(a, b)] = { status: 'war', since: 1, modifiers: {} };
};

beforeEach(() => { vi.clearAllMocks(); });

// scout: speed 5, sensors 4, armed.  frigate: speed 4, sensors 2, armed.  outpost: speed 3, sensors 1, unarmed.
describe('fleet properties', () => {
  it('speed is the slowest ship, sensors the best, 0 when empty', () => {
    const s = makeState();
    expect(fleetSpeed(s, addFleet(s, 0, H(0, 0), ['scout']))).toBe(5);
    const mixed = addFleet(s, 0, H(0, 0), ['scout', 'frigate', 'outpost']);
    expect(fleetSpeed(s, mixed)).toBe(3);
    expect(fleetSensorRange(s, mixed)).toBe(4);
    const empty: Fleet = { id: 'x', owner: 0, name: 'Empty', hex: H(0, 0), shipIds: [], movesLeft: 0, path: null };
    expect(fleetSpeed(s, empty)).toBe(0);
    expect(fleetSensorRange(s, empty)).toBe(0);
    expect(fleetCloaked(s, empty)).toBe(false);
    expect(fleetIsArmed(s, empty)).toBe(false);
  });

  it('cloaked only if every ship is; armed if any ship is', () => {
    const s = makeState();
    expect(fleetCloaked(s, addFleet(s, 0, H(0, 0), ['cloak', 'cloak']))).toBe(true);
    expect(fleetCloaked(s, addFleet(s, 0, H(0, 0), ['cloak', 'scout']))).toBe(false);
    expect(fleetIsArmed(s, addFleet(s, 0, H(0, 0), ['outpost']))).toBe(false);
    expect(fleetIsArmed(s, addFleet(s, 0, H(0, 0), ['outpost', 'frigate']))).toBe(true);
  });
});

describe('spawnShip', () => {
  it('creates a full-health ship in its own new fleet with no moves', () => {
    const s = makeState();
    const hex = H(1, 1);
    const ship = spawnShip(s, 1, 'p1-frigate', hex);
    const fleet = s.fleets[ship.fleetId];
    const stats = computeStats(s.players[1].designs.find((d) => d.id === 'p1-frigate')!);
    expect(ship).toMatchObject({ owner: 1, designId: 'p1-frigate', hull: stats.hull, armour: stats.armour, kills: 0 });
    expect(ship.name).toMatch(/^Lancer \d+$/);
    expect(s.ships[ship.id]).toBe(ship);
    expect(fleet).toMatchObject({ owner: 1, name: '1st Fleet', hex, shipIds: [ship.id], movesLeft: 0, path: null });
    expect(fleet.hex).not.toBe(hex); // copied, not shared
  });

  it('names fleets with the lowest free ordinal per player', () => {
    const s = makeState();
    const a = spawnShip(s, 0, 'p0-scout', H(0, 0));
    const b = spawnShip(s, 0, 'p0-scout', H(0, 0));
    const c = spawnShip(s, 0, 'p0-scout', H(0, 0));
    expect([a, b, c].map((x) => s.fleets[x.fleetId].name)).toEqual(['1st Fleet', '2nd Fleet', '3rd Fleet']);
    expect(s.fleets[spawnShip(s, 1, 'p1-scout', H(0, 0)).fleetId].name).toBe('1st Fleet');
    removeShip(s, b.id);
    expect(s.fleets[spawnShip(s, 0, 'p0-scout', H(0, 0)).fleetId].name).toBe('2nd Fleet');
    expect(new Set(Object.keys(s.ships)).size).toBe(4);
  });

  it('throws for an unknown design', () => {
    expect(() => spawnShip(makeState(), 0, 'nope', H(0, 0))).toThrow();
  });
});

describe('findPath', () => {
  it('finds a straight shortest path, excluding start and including target', () => {
    const s = makeState();
    const f = addFleet(s, 0, H(0, 0));
    const path = findPath(s, f.id, H(4, 0)) as Hex[];
    expect(path).toHaveLength(4);
    expect(path[3]).toEqual(H(4, 0));
    expect(distance(H(0, 0), path[0])).toBe(1);
    for (let i = 1; i < path.length; i++) expect(distance(path[i - 1], path[i])).toBe(1);
    expect(findPath(s, f.id, H(0, 0))).toEqual([]);
  });

  it('returns null for off-map targets, black holes and unknown fleets', () => {
    const s = makeState();
    const f = addFleet(s, 0, H(0, 0));
    setTerrain(s, H(2, 0), 'blackhole');
    expect(findPath(s, f.id, H(9, 0))).toBeNull();
    expect(findPath(s, f.id, H(2, 0))).toBeNull();
    expect(findPath(s, 'nope', H(1, 0))).toBeNull();
  });

  it('goes around black holes and returns null when walled in', () => {
    const s = makeState();
    const f = addFleet(s, 0, H(0, 0));
    setTerrain(s, H(1, 0), 'blackhole');
    const path = findPath(s, f.id, H(2, 0)) as Hex[];
    expect(path).toHaveLength(3);
    for (const h of path) expect(s.tiles[key(h)].terrain).not.toBe('blackhole');
    for (const h of hexesInRange(H(0, 0), 1)) if (distance(h, H(0, 0)) === 1) setTerrain(s, h, 'blackhole');
    expect(findPath(s, f.id, H(3, 0))).toBeNull();
  });

  it('prefers a detour over a long asteroid crossing', () => {
    const s = makeState();
    const f = addFleet(s, 0, H(-3, 0));
    for (const h of [H(-2, 0), H(-1, 0), H(0, 0), H(1, 0), H(2, 0)]) setTerrain(s, h, 'asteroids');
    const path = findPath(s, f.id, H(3, 0)) as Hex[];
    // straight through = 5 asteroids + 1 = 11; around = 7
    expect(path).toHaveLength(7);
    for (const h of path) expect(s.tiles[key(h)].terrain).toBe('empty');
  });

  it('treats unexplored terrain as open space', () => {
    const s = makeState(8, false);
    const f = addFleet(s, 0, H(0, 0));
    setTerrain(s, H(3, 0), 'blackhole');
    expect(findPath(s, f.id, H(3, 0))).toHaveLength(3); // we do not know it is a black hole yet
    s.players[0].explored[key(H(3, 0))] = 1;
    expect(findPath(s, f.id, H(3, 0))).toBeNull();
  });
});

describe('moveFleet', () => {
  it('spends 1 move per empty hex and reveals the map as it goes', () => {
    const s = makeState(8, false);
    const f = addFleet(s, 0, H(0, 0));
    const res = moveFleet(s, f.id, H(3, 0));
    expect(res.outcome).toBe('arrived');
    expect(res.moved).toHaveLength(3);
    expect(f.hex).toEqual(H(3, 0));
    expect(f.movesLeft).toBe(2);
    expect(f.path).toBeNull();
    expect(isVisible(s, 0, H(7, 0))).toBe(true);
    expect(isExplored(s, 0, H(-3, 0))).toBe(true); // seen on the way
    expect(isVisible(s, 0, H(-3, 0))).toBe(false);
  });

  it('nebulas and systems cost 1, asteroids cost 2', () => {
    const s = makeState();
    setTerrain(s, H(1, 0), 'nebula');
    addSystem(s, H(2, 0), null);
    setTerrain(s, H(3, 0), 'asteroids');
    const f = addFleet(s, 0, H(0, 0));
    moveFleet(s, f.id, H(1, 0));
    expect(f.movesLeft).toBe(4);
    moveFleet(s, f.id, H(2, 0));
    expect(f.movesLeft).toBe(3);
    moveFleet(s, f.id, H(3, 0));
    expect(f.movesLeft).toBe(1);
  });

  it('a fleet with 1 move left may still enter an asteroid field', () => {
    const s = makeState();
    setTerrain(s, H(1, 0), 'asteroids');
    setTerrain(s, H(2, 0), 'asteroids');
    const f = addFleet(s, 0, H(0, 0));
    f.movesLeft = 1;
    const res = moveFleet(s, f.id, H(2, 0));
    expect(res.outcome).toBe('out_of_moves');
    expect(f.hex).toEqual(H(1, 0));
    expect(f.movesLeft).toBe(0);
    expect(f.path).toEqual([H(2, 0)]);
  });

  it('stores the rest of a long route and continues it next turn', () => {
    const s = makeState();
    const f = addFleet(s, 0, H(-6, 0));
    const res = moveFleet(s, f.id, H(6, 0));
    expect(res.outcome).toBe('out_of_moves');
    expect(res.moved).toHaveLength(5);
    expect(f.hex).toEqual(H(-1, 0));
    expect(f.path).toHaveLength(7);
    expect((f.path as Hex[])[6]).toEqual(H(6, 0));

    // nothing happens without movement points
    continueFleetPaths(s, 0);
    expect(f.hex).toEqual(H(-1, 0));

    resetMoves(s, 0);
    continueFleetPaths(s, 1); // someone else's turn: untouched
    expect(f.hex).toEqual(H(-1, 0));
    continueFleetPaths(s, 0);
    expect(f.hex).toEqual(H(4, 0));
    expect(f.path).toHaveLength(2);

    resetMoves(s);
    continueFleetPaths(s, 0);
    expect(f.hex).toEqual(H(6, 0));
    expect(f.path).toBeNull();
    expect(f.movesLeft).toBe(3);
  });

  it('with no moves left the order is remembered', () => {
    const s = makeState();
    const f = addFleet(s, 0, H(0, 0));
    f.movesLeft = 0;
    const res = moveFleet(s, f.id, H(2, 0));
    expect(res).toEqual({ moved: [], outcome: 'out_of_moves' });
    expect(f.path).toHaveLength(2);
  });

  it('handles moving to its own hex, off the map, into a black hole, and bad ids', () => {
    const s = makeState();
    const f = addFleet(s, 0, H(0, 0));
    f.path = [H(1, 0)];
    expect(moveFleet(s, f.id, H(0, 0))).toEqual({ moved: [], outcome: 'arrived' });
    expect(f.path).toBeNull();
    expect(moveFleet(s, f.id, H(20, 0)).outcome).toBe('blocked');
    setTerrain(s, H(1, 0), 'blackhole');
    expect(moveFleet(s, f.id, H(1, 0)).outcome).toBe('blocked');
    expect(f.hex).toEqual(H(0, 0));
    expect(f.movesLeft).toBe(5);
    expect(moveFleet(s, 'nope', H(1, 0)).outcome).toBe('blocked');
    s.fleets.empty = { id: 'empty', owner: 0, name: 'Empty', hex: H(0, 0), shipIds: [], movesLeft: 3, path: null };
    expect(moveFleet(s, 'empty', H(0, 1)).outcome).toBe('blocked');
  });

  it('never enters a black hole it discovers on the way, and routes around it', () => {
    const s = makeState(8, false);
    setTerrain(s, H(0, 0), 'blackhole');
    const f = addFleet(s, 0, H(-7, 0), ['outpost']); // sensor range 1: finds out late
    for (let turn = 0; turn < 8 && !(f.hex.q === 7 && f.hex.r === 0); turn++) {
      f.movesLeft = 3;
      const res = moveFleet(s, f.id, H(7, 0));
      for (const h of res.moved) expect(s.tiles[key(h)].terrain).not.toBe('blackhole');
    }
    expect(f.hex).toEqual(H(7, 0));
  });

  it('stops and re-plans when the next step turns out to be a black hole', () => {
    const s = makeState(8, false);
    const f = addFleet(s, 0, H(0, 0));
    setTerrain(s, H(1, 0), 'blackhole'); // adjacent but visibility has not been computed yet
    const res = moveFleet(s, f.id, H(2, 0));
    expect(res.outcome).toBe('arrived');
    expect(res.moved).toHaveLength(3);
    expect(f.hex).toEqual(H(2, 0));
  });

  it('fleets of players at peace never block or fight; fleets may share a hex', () => {
    const s = makeState();
    const f = addFleet(s, 0, H(0, 0));
    addFleet(s, 1, H(1, 0), ['frigate']);
    addFleet(s, 0, H(2, 0));
    addSystem(s, H(2, 0), 2, ['defence_platform']);
    const res = moveFleet(s, f.id, H(2, 0));
    expect(res.outcome).toBe('arrived');
    expect(s.pendingBattles).toEqual([]);
    expect(resolvePendingAuto).not.toHaveBeenCalled();
    expect(captureSystem).not.toHaveBeenCalled();
    expect(s.systems.s1.owner).toBe(2);
  });
});

describe('battles', () => {
  it('human attacking an enemy fleet queues a pending battle and stops next to it', () => {
    const s = makeState();
    war(s, 0, 1);
    const f = addFleet(s, 0, H(0, 0));
    const enemy = addFleet(s, 1, H(3, 0), ['frigate']);
    const res = moveFleet(s, f.id, H(5, 0));
    expect(res.outcome).toBe('battle');
    expect(res.moved).toEqual([H(1, 0), H(2, 0)]);
    expect(f.hex).toEqual(H(2, 0));
    expect(f.movesLeft).toBe(0);
    expect(f.path).toBeNull();
    expect(s.pendingBattles).toHaveLength(1);
    expect(s.pendingBattles[0]).toEqual({
      id: res.pendingBattleId, attacker: 0, defender: 1, attackerFleetIds: [f.id], fromHex: H(2, 0), hex: H(3, 0),
    });
    expect(enemy.hex).toEqual(H(3, 0));
    expect(resolvePendingAuto).not.toHaveBeenCalled();
    expect(hostileFleetsAt(s, 0, H(3, 0))).toEqual([enemy]);
    expect(hostileFleetsAt(s, 2, H(3, 0))).toEqual([]);
  });

  it('a committed attacker cannot move, merge or split, and never gets a second battle', () => {
    const s = makeState();
    war(s, 0, 1);
    const f = addFleet(s, 0, H(0, 0), ['scout', 'frigate']);
    const other = addFleet(s, 0, H(0, 0));
    addFleet(s, 1, H(1, 0), ['frigate']);
    addFleet(s, 1, H(0, 1), ['frigate']);
    expect(moveFleet(s, f.id, H(1, 0)).outcome).toBe('battle');
    f.movesLeft = 4; // even with moves
    expect(moveFleet(s, f.id, H(0, 1)).outcome).toBe('blocked');
    expect(moveFleet(s, f.id, H(-1, 0)).outcome).toBe('blocked');
    expect(f.hex).toEqual(H(0, 0));
    expect(s.pendingBattles).toHaveLength(1);
    expect(reachableHexes(s, f.id)).toEqual({});
    expect(mergeFleets(s, f.id, other.id)).toBe(false);
    expect(splitFleet(s, f.id, [f.shipIds[0]])).toBeNull();
  });

  it('a second fleet attacking the same hex from the same place joins the battle', () => {
    const s = makeState();
    war(s, 0, 1);
    const a = addFleet(s, 0, H(0, 0));
    const b = addFleet(s, 0, H(0, 0), ['frigate']);
    const c = addFleet(s, 0, H(2, 0), ['frigate']);
    addFleet(s, 1, H(1, 0), ['frigate']);
    const first = moveFleet(s, a.id, H(1, 0));
    const second = moveFleet(s, b.id, H(1, 0));
    const third = moveFleet(s, c.id, H(1, 0));
    expect(second.pendingBattleId).toBe(first.pendingBattleId);
    expect(third.pendingBattleId).not.toBe(first.pendingBattleId);
    expect(s.pendingBattles).toHaveLength(2);
    expect(s.pendingBattles[0].attackerFleetIds).toEqual([a.id, b.id]);
  });

  it('an AI attacking the human also waits for the human', () => {
    const s = makeState();
    war(s, 0, 1);
    addFleet(s, 0, H(1, 0));
    const ai = addFleet(s, 1, H(0, 0), ['frigate']);
    const res = moveFleet(s, ai.id, H(1, 0));
    expect(res.outcome).toBe('battle');
    expect(res.pendingBattleId).toBeDefined();
    expect(s.pendingBattles[0]).toMatchObject({ attacker: 1, defender: 0 });
    expect(resolvePendingAuto).not.toHaveBeenCalled();
  });

  it('AI against AI is auto-resolved immediately', () => {
    const s = makeState();
    war(s, 1, 2);
    const ai = addFleet(s, 1, H(0, 0), ['frigate']);
    addFleet(s, 2, H(1, 0), ['frigate']);
    const res = moveFleet(s, ai.id, H(1, 0));
    expect(res.outcome).toBe('battle');
    expect(res.pendingBattleId).toBeUndefined();
    expect(resolvePendingAuto).toHaveBeenCalledTimes(1);
    expect(s.pendingBattles).toEqual([]);
  });

  it('fights the enemy with the most ships first and ignores neutrals', () => {
    const s = makeState();
    s.players.push(makePlayer(3));
    war(s, 0, 1);
    war(s, 0, 2);
    addFleet(s, 1, H(1, 0), ['frigate']);
    addFleet(s, 2, H(1, 0), ['frigate', 'frigate']);
    addFleet(s, 3, H(1, 0), ['frigate', 'frigate', 'frigate']); // at peace with us
    const f = addFleet(s, 0, H(0, 0));
    moveFleet(s, f.id, H(1, 0));
    expect(s.pendingBattles[0].defender).toBe(2);
  });

  it('defence platforms alone force a battle', () => {
    const s = makeState();
    war(s, 0, 1);
    addSystem(s, H(1, 0), 1, ['shipyard', 'defence_platform']);
    const f = addFleet(s, 0, H(0, 0));
    const res = moveFleet(s, f.id, H(1, 0));
    expect(res.outcome).toBe('battle');
    expect(s.pendingBattles[0]).toMatchObject({ attacker: 0, defender: 1, hex: H(1, 0) });
    expect(captureSystem).not.toHaveBeenCalled();
    expect(f.hex).toEqual(H(0, 0));
  });

  it('an armed fleet captures an undefended enemy system by entering it', () => {
    const s = makeState();
    war(s, 0, 1);
    const sys = addSystem(s, H(2, 0), 1, ['shipyard']);
    const f = addFleet(s, 0, H(0, 0));
    const res = moveFleet(s, f.id, H(2, 0));
    expect(res.outcome).toBe('arrived');
    expect(f.hex).toEqual(H(2, 0));
    expect(captureSystem).toHaveBeenCalledTimes(1);
    expect(captureSystem).toHaveBeenCalledWith(s, sys.id, 0);
    expect(s.pendingBattles).toEqual([]);
  });

  it('unarmed fleets can neither capture nor attack', () => {
    const s = makeState();
    war(s, 0, 1);
    addSystem(s, H(1, 0), 1);
    addFleet(s, 1, H(0, 1), ['frigate']);
    const f = addFleet(s, 0, H(0, 0), ['outpost']);
    expect(moveFleet(s, f.id, H(1, 0)).outcome).toBe('blocked');
    expect(moveFleet(s, f.id, H(0, 1)).outcome).toBe('blocked');
    expect(f.hex).toEqual(H(0, 0));
    expect(f.path).toBeNull();
    expect(captureSystem).not.toHaveBeenCalled();
    expect(s.pendingBattles).toEqual([]);
  });

  it('a defended system held by fleets only is fought for, not captured', () => {
    const s = makeState();
    war(s, 0, 1);
    addSystem(s, H(1, 0), 1);
    addFleet(s, 1, H(1, 0), ['frigate']);
    const f = addFleet(s, 0, H(0, 0));
    expect(moveFleet(s, f.id, H(1, 0)).outcome).toBe('battle');
    expect(captureSystem).not.toHaveBeenCalled();
  });
});

describe('reachableHexes', () => {
  it('covers everything within movesLeft on open space, excluding the start', () => {
    const s = makeState();
    const f = addFleet(s, 0, H(0, 0));
    f.movesLeft = 2;
    const reach = reachableHexes(s, f.id);
    expect(Object.keys(reach)).toHaveLength(18);
    expect(reach[key(H(0, 0))]).toBeUndefined();
    expect(reach[key(H(1, 0))]).toBe(1);
    expect(reach[key(H(2, -1))]).toBe(2);
    expect(reach[key(H(3, 0))]).toBeUndefined();
  });

  it('accounts for asteroids, black holes and the map edge', () => {
    const s = makeState(3);
    setTerrain(s, H(1, 0), 'asteroids');
    setTerrain(s, H(-1, 0), 'blackhole');
    const f = addFleet(s, 0, H(0, 0));
    f.movesLeft = 2;
    const reach = reachableHexes(s, f.id);
    expect(reach[key(H(1, 0))]).toBe(2);
    expect(reach[key(H(2, 0))]).toBeUndefined(); // only through the asteroids
    expect(reach[key(H(-1, 0))]).toBeUndefined();
    for (const k of Object.keys(reach)) expect(s.tiles[k]).toBeDefined();

    // 1 move left: an adjacent asteroid field is still reachable, at the cost of that last move
    f.movesLeft = 1;
    expect(reachableHexes(s, f.id)[key(H(1, 0))]).toBe(1);
  });

  it('agrees with moveFleet about what can be reached', () => {
    const s = makeState(5);
    for (const h of [H(1, 0), H(1, -1), H(0, 2), H(-2, 1)]) setTerrain(s, h, 'asteroids');
    setTerrain(s, H(0, -2), 'blackhole');
    const probe = addFleet(s, 0, H(0, 0), ['frigate']);
    const reach = reachableHexes(s, probe.id);
    for (const h of hexesInRange(H(0, 0), 5)) {
      if (h.q === 0 && h.r === 0) continue;
      const f = addFleet(s, 0, H(0, 0), ['frigate']);
      const res = moveFleet(s, f.id, h);
      expect(res.outcome === 'arrived', key(h)).toBe(reach[key(h)] !== undefined);
    }
  });

  it('is empty without moves and for unknown fleets, and stops at visible enemies', () => {
    const s = makeState();
    const f = addFleet(s, 0, H(0, 0));
    f.movesLeft = 0;
    expect(reachableHexes(s, f.id)).toEqual({});
    expect(reachableHexes(s, 'nope')).toEqual({});

    // a corridor of black holes with an enemy standing in it
    const t = makeState(2);
    war(t, 0, 1);
    for (const h of hexesInRange(H(0, 0), 2)) if (h.r !== 0) setTerrain(t, h, 'blackhole');
    const g = addFleet(t, 0, H(-2, 0));
    addFleet(t, 1, H(0, 0), ['frigate']);
    moveFleet(t, g.id, H(-2, 0)); // no-op; visibility for player 0 is computed by the next line
    g.movesLeft = 5;
    moveFleet(t, g.id, H(-1, 0));
    const reach = reachableHexes(t, g.id);
    expect(reach[key(H(0, 0))]).toBe(1);        // can attack it
    expect(reach[key(H(1, 0))]).toBeUndefined(); // cannot pass through it
  });
});

describe('merge and split', () => {
  it('merges two fleets of the same owner on the same hex', () => {
    const s = makeState();
    const a = addFleet(s, 0, H(0, 0), ['scout']);
    const b = addFleet(s, 0, H(0, 0), ['frigate', 'frigate']);
    a.movesLeft = 5;
    b.movesLeft = 2;
    const bShips = [...b.shipIds];
    expect(mergeFleets(s, a.id, b.id)).toBe(true);
    expect(s.fleets[b.id]).toBeUndefined();
    expect(a.shipIds).toHaveLength(3);
    expect(a.movesLeft).toBe(2);
    for (const id of bShips) expect(s.ships[id].fleetId).toBe(a.id);
  });

  it('refuses invalid merges', () => {
    const s = makeState();
    const a = addFleet(s, 0, H(0, 0));
    const elsewhere = addFleet(s, 0, H(1, 0));
    const foreign = addFleet(s, 1, H(0, 0));
    expect(mergeFleets(s, a.id, a.id)).toBe(false);
    expect(mergeFleets(s, a.id, elsewhere.id)).toBe(false);
    expect(mergeFleets(s, a.id, foreign.id)).toBe(false);
    expect(mergeFleets(s, a.id, 'nope')).toBe(false);
    expect(Object.keys(s.fleets)).toHaveLength(3);
  });

  it('splits ships into a new fleet on the same hex', () => {
    const s = makeState();
    const f = addFleet(s, 0, H(2, 1), ['scout', 'frigate', 'outpost']);
    const [scout, frigate, outpost] = f.shipIds;
    const id = splitFleet(s, f.id, [scout]) as string;
    const fresh = s.fleets[id];
    expect(fresh).toMatchObject({ owner: 0, hex: H(2, 1), shipIds: [scout], path: null });
    expect(fresh.name).not.toBe(f.name);
    expect(s.ships[scout].fleetId).toBe(id);
    expect(f.shipIds).toEqual([frigate, outpost]);
    // nobody has moved yet, so each half gets its own full speed
    expect(fresh.movesLeft).toBe(5);
    expect(f.movesLeft).toBe(3);
  });

  it('moves already spent carry over to both halves', () => {
    const s = makeState();
    const f = addFleet(s, 0, H(0, 0), ['scout', 'outpost']); // speed 3
    moveFleet(s, f.id, H(2, 0));
    expect(f.movesLeft).toBe(1);
    const scoutFleet = s.fleets[splitFleet(s, f.id, [f.shipIds[0]]) as string];
    expect(scoutFleet.movesLeft).toBe(3); // 5 − 2 used
    expect(f.movesLeft).toBe(1);

    // a fleet that has spent everything gains nothing by splitting
    const g = addFleet(s, 0, H(0, 0), ['scout', 'outpost']);
    g.movesLeft = 0;
    expect(s.fleets[splitFleet(s, g.id, [g.shipIds[0]]) as string].movesLeft).toBe(2);
    const h = addFleet(s, 0, H(0, 0), ['scout', 'scout']);
    h.movesLeft = 0;
    expect(s.fleets[splitFleet(s, h.id, [h.shipIds[0]]) as string].movesLeft).toBe(0);
  });

  it('refuses invalid splits', () => {
    const s = makeState();
    const f = addFleet(s, 0, H(0, 0), ['scout', 'frigate']);
    const other = addFleet(s, 0, H(0, 0));
    expect(splitFleet(s, f.id, [])).toBeNull();
    expect(splitFleet(s, f.id, [...f.shipIds])).toBeNull(); // must leave one behind
    expect(splitFleet(s, f.id, [other.shipIds[0]])).toBeNull();
    expect(splitFleet(s, f.id, ['nope'])).toBeNull();
    expect(splitFleet(s, f.id, [f.shipIds[0], f.shipIds[0], f.shipIds[1]])).toBeNull();
    expect(splitFleet(s, 'nope', ['x'])).toBeNull();
    expect(Object.keys(s.fleets)).toHaveLength(2);
    expect(f.shipIds).toHaveLength(2);
  });
});

describe('removeShip', () => {
  it('removes the ship, and the fleet once it is empty', () => {
    const s = makeState();
    const f = addFleet(s, 0, H(0, 0), ['scout', 'frigate']);
    const [a, b] = f.shipIds;
    removeShip(s, a);
    expect(s.ships[a]).toBeUndefined();
    expect(s.fleets[f.id].shipIds).toEqual([b]);
    removeShip(s, b);
    expect(s.fleets[f.id]).toBeUndefined();
    expect(() => removeShip(s, b)).not.toThrow();
    expect(s.players[0].stats.shipsLost).toBe(0);
  });

  it('drops a vanished fleet from pending battles and removes battles with no attackers', () => {
    const s = makeState();
    war(s, 0, 1);
    const a = addFleet(s, 0, H(0, 0));
    const b = addFleet(s, 0, H(0, 0), ['frigate']);
    const c = addFleet(s, 0, H(2, 0));
    addFleet(s, 1, H(1, 0), ['frigate']);
    moveFleet(s, a.id, H(1, 0));
    moveFleet(s, b.id, H(1, 0));
    moveFleet(s, c.id, H(1, 0));
    expect(s.pendingBattles).toHaveLength(2);
    removeShip(s, a.shipIds[0]);
    expect(s.pendingBattles).toHaveLength(2);
    expect(s.pendingBattles[0].attackerFleetIds).toEqual([b.id]);
    disbandShip(s, c.shipIds[0]);
    expect(s.pendingBattles).toHaveLength(1);
    removeShip(s, b.shipIds[0]);
    expect(s.pendingBattles).toEqual([]);
  });
});

describe('claiming systems', () => {
  it('an outpost ship on an unowned system founds a colony and is used up', () => {
    const s = makeState();
    const sys = addSystem(s, H(1, 0), null);
    const f = addFleet(s, 0, H(0, 0), ['outpost', 'scout']);
    expect(canClaim(s, f.id)).toBe(false); // not there yet
    moveFleet(s, f.id, H(1, 0));
    expect(canClaim(s, f.id)).toBe(true);
    expect(claimSystem(s, f.id)).toBe(true);
    expect(foundColony).toHaveBeenCalledWith(s, sys.id, 0);
    expect(sys.owner).toBe(0);
    expect(f.shipIds).toHaveLength(1);
    expect(s.ships[f.shipIds[0]].designId).toBe('p0-scout');
    expect(s.events.filter((e) => e.type === 'system_claimed' && e.player === 0)).toHaveLength(1);
    expect(s.players[0].systemIntel[sys.id].owner).toBe(0);
    // cannot claim twice
    expect(canClaim(s, f.id)).toBe(false);
    expect(claimSystem(s, f.id)).toBe(false);
  });

  it('a lone outpost ship disappears with its fleet', () => {
    const s = makeState();
    addSystem(s, H(0, 0), null);
    const f = addFleet(s, 1, H(0, 0), ['outpost']);
    expect(claimSystem(s, f.id)).toBe(true);
    expect(s.fleets[f.id]).toBeUndefined();
    expect(Object.keys(s.ships)).toHaveLength(0);
    expect(isVisible(s, 1, H(2, 0))).toBe(true); // the new colony's sensors
  });

  it('cannot claim owned systems, empty space, or without an outpost ship', () => {
    const s = makeState();
    addSystem(s, H(0, 0), 1);
    addSystem(s, H(2, 0), null);
    expect(claimSystem(s, addFleet(s, 0, H(0, 0), ['outpost']).id)).toBe(false);
    expect(claimSystem(s, addFleet(s, 0, H(1, 0), ['outpost']).id)).toBe(false);
    expect(claimSystem(s, addFleet(s, 0, H(2, 0), ['scout', 'frigate']).id)).toBe(false);
    expect(claimSystem(s, 'nope')).toBe(false);
    expect(foundColony).not.toHaveBeenCalled();
    expect(Object.keys(s.ships)).toHaveLength(4);
  });
});

describe('black holes', () => {
  it('pulls a fleet 2 hexes away one hex closer and then damages it', () => {
    const s = makeState();
    setTerrain(s, H(0, 0), 'blackhole');
    const f = addFleet(s, 0, H(2, 0), ['frigate']);
    const ship = s.ships[f.shipIds[0]];
    const full = ship.hull;
    const loss = Math.ceil(full * BLACKHOLE_DAMAGE);
    applyBlackHoles(s);
    expect(f.hex).toEqual(H(1, 0));
    expect(ship.hull).toBe(full - loss);
    expect(s.events.filter((e) => e.type === 'blackhole' && e.player === 0)).toHaveLength(1);

    // already adjacent: not pulled into the hole, but damaged again
    applyBlackHoles(s);
    expect(f.hex).toEqual(H(1, 0));
    expect(ship.hull).toBe(full - 2 * loss);
  });

  it('leaves fleets 3 or more hexes away alone', () => {
    const s = makeState();
    setTerrain(s, H(0, 0), 'blackhole');
    const f = addFleet(s, 0, H(3, 0), ['frigate']);
    const g = addFleet(s, 1, H(-2, 5), ['frigate']);
    const full = s.ships[f.shipIds[0]].hull;
    applyBlackHoles(s);
    expect(f.hex).toEqual(H(3, 0));
    expect(g.hex).toEqual(H(-2, 5));
    expect(s.ships[f.shipIds[0]].hull).toBe(full);
    expect(s.events).toEqual([]);
  });

  it('pulls from every direction to a real, passable hex', () => {
    const s = makeState();
    setTerrain(s, H(0, 0), 'blackhole');
    const fleets = hexesInRange(H(0, 0), 2).filter((h) => distance(h, H(0, 0)) === 2).map((h) => addFleet(s, 1, h, ['frigate']));
    applyBlackHoles(s);
    for (const f of fleets) {
      expect(distance(f.hex, H(0, 0))).toBe(1);
      expect(s.tiles[key(f.hex)].terrain).toBe('empty');
    }
  });

  it('destroys ships that run out of hull and counts them as lost', () => {
    const s = makeState();
    setTerrain(s, H(0, 0), 'blackhole');
    const f = addFleet(s, 0, H(1, 0), ['frigate', 'scout']);
    const [frigate, scout] = f.shipIds;
    s.ships[scout].hull = 3;
    applyBlackHoles(s);
    expect(s.ships[scout]).toBeUndefined();
    expect(s.ships[frigate]).toBeDefined();
    expect(s.players[0].stats.shipsLost).toBe(1);
    expect(s.fleets[f.id].shipIds).toEqual([frigate]);

    s.ships[frigate].hull = 1;
    applyBlackHoles(s);
    expect(s.fleets[f.id]).toBeUndefined();
    expect(s.players[0].stats.shipsLost).toBe(2);
    const events = s.events.filter((e) => e.type === 'blackhole');
    expect(events).toHaveLength(2);
    expect(events[1].text).toContain('destroyed');
  });

  it('re-plans a stored route after the pull', () => {
    const s = makeState();
    setTerrain(s, H(0, 0), 'blackhole');
    const f = addFleet(s, 0, H(2, -2), ['frigate']);
    f.movesLeft = 0;
    moveFleet(s, f.id, H(6, -2));
    expect(f.path).toHaveLength(4);
    applyBlackHoles(s);
    expect(distance(f.hex, H(0, 0))).toBe(1);
    const path = f.path as Hex[];
    expect(path[path.length - 1]).toEqual(H(6, -2));
    expect(distance(f.hex, path[0])).toBe(1);
  });

  it('does nothing on a map without black holes', () => {
    const s = makeState();
    const f = addFleet(s, 0, H(0, 0));
    applyBlackHoles(s);
    expect(f.hex).toEqual(H(0, 0));
    expect(s.events).toEqual([]);
  });
});
