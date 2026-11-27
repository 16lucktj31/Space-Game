import { describe, expect, it } from 'vitest';
import { starterDesigns } from '../src/core/designs';
import { pairKey } from '../src/core/diplomacy';
import { hexesInRange, key } from '../src/core/hex';
import { mergeFleets, spawnShip } from '../src/core/movement';
import type { Fleet, GameState, Hex, Player, Terrain } from '../src/core/types';
import {
  canSeeFleet, isExplored, isVisible, recomputeVisibility, sensorSources, systemSensorRange, visibleForeignFleets,
} from '../src/core/visibility';

// ───────── a small hand-made state: an empty hexagon map, no systems, no ships ─────────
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

function makeState(radius = 8, players = 3): GameState {
  const state: GameState = {
    version: 1,
    settings: { seed: 't', galaxySize: 'small', aiCount: players - 1, difficulty: 'normal', playerName: 'Humans', playerColor: '#fff', tutorial: false },
    rngState: 1, turn: 1, phase: 'player', galaxy: { radius }, tiles: {}, systems: {},
    players: Array.from({ length: players }, (_, i) => makePlayer(i)),
    fleets: {}, ships: {}, diplomacy: {}, pendingBattles: [], events: [], nextId: 0, winner: null,
    tutorial: { step: 0, done: true }, ext: {},
  };
  for (const h of hexesInRange({ q: 0, r: 0 }, radius)) state.tiles[key(h)] = { q: h.q, r: h.r, terrain: 'empty' };
  return state;
}

const H = (q: number, r: number): Hex => ({ q, r });
const setTerrain = (s: GameState, hex: Hex, terrain: Terrain): void => { s.tiles[key(hex)].terrain = terrain; };

/** One fleet holding one ship per design name ('scout' | 'frigate' | 'outpost' | 'cloak'). */
function addFleet(s: GameState, owner: number, hex: Hex, designs: string[] = ['scout']): Fleet {
  const first = spawnShip(s, owner, `p${owner}-${designs[0]}`, hex);
  for (const d of designs.slice(1)) mergeFleets(s, first.fleetId, spawnShip(s, owner, `p${owner}-${d}`, hex).fleetId);
  return s.fleets[first.fleetId];
}

function addSystem(s: GameState, hex: Hex, owner: number | null, buildings: string[] = []): string {
  const id = `s${Object.keys(s.systems).length + 1}`;
  s.systems[id] = {
    id, name: `Sys ${id}`, hex, starColor: '#fff', planets: [], owner,
    colony: owner === null ? null : { buildings, queue: [], isCapital: false, foundedTurn: 1 },
  };
  s.tiles[key(hex)].terrain = 'system';
  s.tiles[key(hex)].systemId = id;
  return id;
}

const war = (s: GameState, a: number, b: number): void => {
  s.diplomacy[pairKey(a, b)] = { status: 'war', since: 1, modifiers: {} };
};
const eventsOf = (s: GameState, player: number, type: string) => s.events.filter((e) => e.player === player && e.type === type);

// scout: hull sensor 3 + Long-range Scanner 1 = 4;  frigate: 2;  outpost: 1
describe('sensor range', () => {
  it('a fleet sees exactly out to its sensor range', () => {
    const s = makeState();
    addFleet(s, 0, H(0, 0), ['scout']);
    recomputeVisibility(s);
    expect(isVisible(s, 0, H(0, 0))).toBe(true);
    expect(isVisible(s, 0, H(4, 0))).toBe(true);
    expect(isVisible(s, 0, H(2, 2))).toBe(true);
    expect(isVisible(s, 0, H(5, 0))).toBe(false);
    expect(isVisible(s, 0, H(3, 2))).toBe(false);
    expect(Object.keys(s.players[0].visible)).toHaveLength(61); // 3·4·5+1
    // other players see nothing of it
    expect(Object.keys(s.players[1].visible)).toHaveLength(0);
  });

  it('uses the best sensor in the fleet', () => {
    const s = makeState();
    addFleet(s, 0, H(0, 0), ['frigate']);
    recomputeVisibility(s, 0);
    expect(isVisible(s, 0, H(2, 0))).toBe(true);
    expect(isVisible(s, 0, H(3, 0))).toBe(false);
    addFleet(s, 0, H(0, 0), ['outpost', 'scout']);
    recomputeVisibility(s, 0);
    expect(isVisible(s, 0, H(4, 0))).toBe(true);
  });

  it('colonies see 2 hexes, more with a sensor array', () => {
    const s = makeState();
    const plain = addSystem(s, H(-4, 0), 0);
    const array = addSystem(s, H(4, 0), 1, ['sensor_array']);
    recomputeVisibility(s);
    expect(systemSensorRange(s, s.systems[plain])).toBe(2);
    expect(isVisible(s, 0, H(-2, 0))).toBe(true);
    expect(isVisible(s, 0, H(-1, 0))).toBe(false);
    expect(systemSensorRange(s, s.systems[array])).toBe(5);
    expect(isVisible(s, 1, H(-1, 0))).toBe(true);
    expect(isVisible(s, 1, H(-2, 0))).toBe(false);
  });

  it('unowned systems and empty fleets are not sensor sources', () => {
    const s = makeState();
    addSystem(s, H(0, 0), null);
    s.fleets.ghost = { id: 'ghost', owner: 0, name: 'Empty', hex: H(1, 1), shipIds: [], movesLeft: 0, path: null };
    recomputeVisibility(s);
    expect(sensorSources(s, 0)).toEqual([]);
    expect(Object.keys(s.players[0].visible)).toHaveLength(0);
  });

  it('does not mark hexes outside the map', () => {
    const s = makeState(3);
    addFleet(s, 0, H(3, 0));
    recomputeVisibility(s);
    for (const k of Object.keys(s.players[0].visible)) expect(s.tiles[k]).toBeDefined();
    expect(isVisible(s, 0, H(4, 0))).toBe(false);
    expect(isExplored(s, 0, H(4, 0))).toBe(false);
  });

  it('dead players see nothing; unknown players are handled', () => {
    const s = makeState();
    addFleet(s, 1, H(0, 0));
    s.players[1].alive = false;
    recomputeVisibility(s);
    expect(Object.keys(s.players[1].visible)).toHaveLength(0);
    expect(isVisible(s, 7, H(0, 0))).toBe(false);
    expect(() => recomputeVisibility(s, 7)).not.toThrow();
  });
});

describe('nebulas', () => {
  it('a nebula hex is only visible from an adjacent hex', () => {
    const s = makeState();
    setTerrain(s, H(1, 0), 'nebula');
    setTerrain(s, H(2, 0), 'nebula');
    addFleet(s, 0, H(0, 0));
    recomputeVisibility(s);
    expect(isVisible(s, 0, H(1, 0))).toBe(true);
    expect(isVisible(s, 0, H(2, 0))).toBe(false);
    // sensors still see past the nebula (no line-of-sight tracing)
    expect(isVisible(s, 0, H(3, 0))).toBe(true);
  });

  it('a fleet inside a nebula only has sensor range 1', () => {
    const s = makeState();
    setTerrain(s, H(0, 0), 'nebula');
    addFleet(s, 0, H(0, 0));
    recomputeVisibility(s);
    expect(isVisible(s, 0, H(0, 0))).toBe(true);
    expect(isVisible(s, 0, H(1, 0))).toBe(true);
    expect(isVisible(s, 0, H(2, 0))).toBe(false);
    expect(Object.keys(s.players[0].visible)).toHaveLength(7);
  });

  it('a fleet hiding in a nebula is only seen from next door', () => {
    const s = makeState();
    setTerrain(s, H(2, 0), 'nebula');
    const hider = addFleet(s, 1, H(2, 0));
    const watcher = addFleet(s, 0, H(0, 0));
    recomputeVisibility(s);
    expect(canSeeFleet(s, 0, hider)).toBe(false);
    expect(visibleForeignFleets(s, 0)).toEqual([]);
    // the hider (range 1 inside the nebula) cannot see the watcher either
    expect(canSeeFleet(s, 1, watcher)).toBe(false);
    watcher.hex = H(1, 0);
    recomputeVisibility(s);
    expect(canSeeFleet(s, 0, hider)).toBe(true);
    expect(canSeeFleet(s, 1, watcher)).toBe(true);
  });
});

describe('seeing fleets', () => {
  it('own fleets are always visible; foreign ones need a visible hex', () => {
    const s = makeState();
    const mine = addFleet(s, 0, H(0, 0));
    const near = addFleet(s, 1, H(3, 0), ['frigate']);
    const far = addFleet(s, 2, H(6, 0), ['frigate']);
    recomputeVisibility(s);
    expect(canSeeFleet(s, 0, mine)).toBe(true);
    expect(canSeeFleet(s, 0, near)).toBe(true);
    expect(canSeeFleet(s, 0, far)).toBe(false);
    expect(visibleForeignFleets(s, 0)).toEqual([near]);
    // the frigates (range 2) do not see the scout 3 away
    expect(visibleForeignFleets(s, 1)).toEqual([]);
    expect(canSeeFleet(s, 1, near)).toBe(true);
  });

  it('cloaked fleets are only seen from an adjacent hex', () => {
    const s = makeState();
    const ghost = addFleet(s, 1, H(2, 0), ['cloak', 'cloak']);
    const watcher = addFleet(s, 0, H(0, 0));
    recomputeVisibility(s);
    expect(isVisible(s, 0, ghost.hex)).toBe(true);
    expect(canSeeFleet(s, 0, ghost)).toBe(false);
    expect(visibleForeignFleets(s, 0)).toEqual([]);
    watcher.hex = H(1, 0);
    recomputeVisibility(s);
    expect(canSeeFleet(s, 0, ghost)).toBe(true);
    expect(visibleForeignFleets(s, 0)).toEqual([ghost]);
  });

  it('a colony next door also reveals cloaked fleets', () => {
    const s = makeState();
    addSystem(s, H(0, 0), 0);
    const adjacent = addFleet(s, 1, H(1, 0), ['cloak']);
    const further = addFleet(s, 1, H(2, 0), ['cloak']);
    recomputeVisibility(s);
    expect(canSeeFleet(s, 0, adjacent)).toBe(true);
    expect(canSeeFleet(s, 0, further)).toBe(false);
  });

  it('one uncloaked ship gives the whole fleet away', () => {
    const s = makeState();
    const mixed = addFleet(s, 1, H(3, 0), ['cloak', 'frigate']);
    addFleet(s, 0, H(0, 0));
    recomputeVisibility(s);
    expect(canSeeFleet(s, 0, mixed)).toBe(true);
  });
});

describe('explored and intel', () => {
  it('explored hexes stay explored after the fleet leaves', () => {
    const s = makeState();
    const f = addFleet(s, 0, H(-4, 0));
    recomputeVisibility(s);
    expect(isExplored(s, 0, H(-8, 0))).toBe(true);
    expect(isExplored(s, 0, H(4, 0))).toBe(false);
    f.hex = H(4, 0);
    recomputeVisibility(s);
    expect(isVisible(s, 0, H(-8, 0))).toBe(false);
    expect(isExplored(s, 0, H(-8, 0))).toBe(true);
    expect(isExplored(s, 0, H(8, 0))).toBe(true);
    // everything visible is explored
    for (const k of Object.keys(s.players[0].visible)) expect(s.players[0].explored[k]).toBe(1);
  });

  it('remembers the last known owner of a system', () => {
    const s = makeState();
    const sys = addSystem(s, H(3, 0), null);
    const f = addFleet(s, 0, H(0, 0));
    recomputeVisibility(s);
    expect(s.players[0].systemIntel[sys]).toEqual({ owner: null, turn: 1 });
    expect(s.players[1].systemIntel[sys]).toBeUndefined();

    // changes hands while we are looking
    s.turn = 3;
    s.systems[sys].owner = 1;
    s.systems[sys].colony = { buildings: [], queue: [], isCapital: false, foundedTurn: 3 };
    recomputeVisibility(s);
    expect(s.players[0].systemIntel[sys]).toEqual({ owner: 1, turn: 3 });

    // changes hands again after we left: our intel is stale
    f.hex = H(-8, 0);
    s.turn = 5;
    s.systems[sys].owner = 2;
    recomputeVisibility(s);
    expect(s.players[0].systemIntel[sys]).toEqual({ owner: 1, turn: 3 });
  });
});

describe('contacts and events', () => {
  it('first contact is recorded for both sides exactly once', () => {
    const s = makeState();
    addFleet(s, 0, H(0, 0));
    addFleet(s, 1, H(3, 0), ['frigate']); // cannot see the scout itself
    recomputeVisibility(s);
    expect(s.players[0].contacts).toEqual([1]);
    expect(s.players[1].contacts).toEqual([0]);
    expect(s.players[2].contacts).toEqual([]);
    expect(eventsOf(s, 0, 'first_contact')).toHaveLength(1);
    expect(eventsOf(s, 0, 'first_contact')[0].text).toContain('Faction 1');
    expect(eventsOf(s, 0, 'first_contact')[0].hex).toEqual(H(3, 0));
    expect(eventsOf(s, 1, 'first_contact')[0].text).toContain('Humans');
    recomputeVisibility(s);
    recomputeVisibility(s, 0);
    expect(s.players[0].contacts).toEqual([1]);
    expect(s.events.filter((e) => e.type === 'first_contact')).toHaveLength(2);
  });

  it('seeing a colony also counts as contact', () => {
    const s = makeState();
    addFleet(s, 0, H(0, 0));
    addSystem(s, H(4, 0), 2);
    recomputeVisibility(s);
    expect(s.players[0].contacts).toEqual([2]);
    expect(s.players[2].contacts).toEqual([0]);
  });

  it('no contact with fleets that are out of sight or hidden', () => {
    const s = makeState();
    setTerrain(s, H(3, 0), 'nebula');
    addFleet(s, 0, H(0, 0), ['frigate']);
    addFleet(s, 1, H(3, 0), ['frigate']);
    addFleet(s, 2, H(-6, 0), ['frigate']);
    recomputeVisibility(s);
    expect(s.players.map((p) => p.contacts)).toEqual([[], [], []]);
    expect(s.events).toEqual([]);
  });

  it('enemy_spotted fires once per sighting, only at war', () => {
    const s = makeState();
    addFleet(s, 0, H(0, 0));
    const enemy = addFleet(s, 1, H(3, 0), ['frigate']);
    addFleet(s, 2, H(0, 3), ['frigate']); // at peace: never reported
    war(s, 0, 1);
    recomputeVisibility(s);
    expect(eventsOf(s, 0, 'enemy_spotted')).toHaveLength(1);
    expect(eventsOf(s, 0, 'enemy_spotted')[0].text).toContain('Faction 1');
    expect(eventsOf(s, 0, 'enemy_spotted')[0].hex).toEqual(H(3, 0));

    // still in sight: no spam
    enemy.hex = H(2, 0);
    recomputeVisibility(s);
    recomputeVisibility(s, 0);
    expect(eventsOf(s, 0, 'enemy_spotted')).toHaveLength(1);

    // leaves and comes back: reported again
    enemy.hex = H(7, 0);
    recomputeVisibility(s);
    enemy.hex = H(3, 0);
    recomputeVisibility(s);
    expect(eventsOf(s, 0, 'enemy_spotted')).toHaveLength(2);
  });

  it('several enemy fleets appearing together make one notification', () => {
    const s = makeState();
    addFleet(s, 0, H(0, 0));
    addFleet(s, 1, H(3, 0), ['frigate']);
    addFleet(s, 1, H(0, 3), ['frigate']);
    war(s, 0, 1);
    recomputeVisibility(s);
    expect(eventsOf(s, 0, 'enemy_spotted')).toHaveLength(1);
    expect(eventsOf(s, 0, 'enemy_spotted')[0].text).toContain('2 enemy fleets');
  });

  it('keeps its bookkeeping in state.ext as plain JSON', () => {
    const s = makeState();
    addFleet(s, 0, H(0, 0));
    addFleet(s, 1, H(3, 0), ['frigate']);
    recomputeVisibility(s);
    expect(JSON.parse(JSON.stringify(s))).toEqual(s);
    expect(s.ext.visibility).toBeDefined();
  });
});

describe('performance', () => {
  it('recomputes a busy medium map quickly', () => {
    const s = makeState(12, 5);
    const hexes = hexesInRange(H(0, 0), 12);
    for (let i = 0; i < 100; i++) addFleet(s, i % 5, hexes[(i * 37) % hexes.length], [i % 2 ? 'scout' : 'frigate']);
    for (let i = 0; i < 40; i++) addSystem(s, hexes[(i * 53 + 11) % hexes.length], i % 5);
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) recomputeVisibility(s);
    expect((performance.now() - t0) / 20).toBeLessThan(25);
  });
});
