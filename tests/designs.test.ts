import { describe, expect, it } from 'vitest';
import { COMPONENTS } from '../src/core/data/components';
import { HULLS } from '../src/core/data/hulls';
import {
  COUNTER_TABLE, computeStats, createDesign, describeCounters, fleetPower, platformDesign, retireDesign, shipStats,
  starterDesigns, validateDesign, weaponMultiplier,
} from '../src/core/designs';
import type { Fleet, GameState, Player, Ship } from '../src/core/types';

function makePlayer(id = 0): Player {
  return {
    id, name: `P${id}`, color: '#fff', isHuman: id === 0, personality: null, alive: true, credits: 0, capitalSystemId: null,
    research: { researched: [], current: null, progress: 0, queue: [] },
    unlockedHulls: ['scout', 'frigate', 'outpost'],
    unlockedComponents: ['laser_1', 'railgun_1', 'armour_1', 'sensor_1'],
    unlockedBuildings: [], unlockedProjects: [],
    designs: starterDesigns(id),
    explored: {}, visible: {}, systemIntel: {}, contacts: [],
    lastIncome: { credits: 0, production: 0, research: 0, upkeep: 0, net: 0 },
    ai: null,
    stats: { shipsBuilt: 0, shipsLost: 0, shipsDestroyed: 0, battlesWon: 0, battlesLost: 0 },
  };
}

function makeState(): GameState {
  return {
    version: 1,
    settings: { seed: 't', galaxySize: 'small', aiCount: 2, difficulty: 'normal', playerName: 'T', playerColor: '#fff', tutorial: false },
    rngState: 12345, turn: 1, phase: 'player', galaxy: { radius: 3 }, tiles: {}, systems: {},
    players: [makePlayer(0), makePlayer(1)],
    fleets: {}, ships: {}, diplomacy: {}, pendingBattles: [], events: [], nextId: 100, winner: null,
    tutorial: { step: 0, done: true }, ext: {},
  };
}

describe('computeStats', () => {
  it('adds the hull and every fitted component', () => {
    const s = computeStats({ hullId: 'frigate', weapons: ['laser_1', 'railgun_1'], utilities: ['armour_1'] });
    const h = HULLS.frigate;
    expect(s.hull).toBe(h.hull);
    expect(s.shields).toBe(h.shields);
    expect(s.armour).toBe(h.armour + COMPONENTS.armour_1.effects!.armour!);
    expect(s.cost).toBe(h.cost + COMPONENTS.laser_1.cost + COMPONENTS.railgun_1.cost + COMPONENTS.armour_1.cost);
    expect(s.weapons.map((w) => w.componentId)).toEqual(['laser_1', 'railgun_1']);
    expect(s.weapons[0]).toMatchObject({ type: 'laser', name: COMPONENTS.laser_1.name, damage: COMPONENTS.laser_1.weapon!.damage });
    expect(s.size).toBe(2);
    expect(s.evasion).toBe(h.evasion);
    expect(s.canColonise).toBe(false);
  });

  it('collects utility effects: PD, flak, engines, sensors, repair, cloak', () => {
    const s = computeStats({ hullId: 'dreadnought', weapons: [], utilities: ['pd_2', 'flak_1', 'engine_2', 'cloak_1'] });
    expect(s.pointDefence).toBe(2);
    expect(s.flak).toBe(1);
    expect(s.speed).toBe(HULLS.dreadnought.speed + 1);
    expect(s.tacticalSpeed).toBe(HULLS.dreadnought.tacticalSpeed + 1);
    expect(s.evasion).toBe(HULLS.dreadnought.evasion + 5 + 10);
    expect(s.cloak).toBe(true);
    expect(computeStats({ hullId: 'cruiser', weapons: [], utilities: ['repair_1'] }).repair).toBeCloseTo(0.06);
    expect(computeStats({ hullId: 'scout', weapons: [], utilities: ['sensor_1'] }).sensorRange).toBe(HULLS.scout.sensorRange + 1);
  });

  it('ignores empty slots and marks colony ships', () => {
    const s = computeStats({ hullId: 'frigate', weapons: ['', 'laser_1'], utilities: [''] });
    expect(s.weapons).toHaveLength(1);
    expect(computeStats({ hullId: 'outpost', weapons: [], utilities: [] }).canColonise).toBe(true);
  });

  it('platforms never move, whatever is fitted', () => {
    const s = computeStats({ hullId: 'platform', weapons: ['laser_1'], utilities: ['engine_2'] });
    expect(s.speed).toBe(0);
    expect(s.tacticalSpeed).toBe(0);
  });

  it('power: unarmed is low, more guns / health / defences is higher', () => {
    const unarmed = computeStats({ hullId: 'outpost', weapons: [], utilities: [] }).power;
    const frigate = computeStats({ hullId: 'frigate', weapons: ['laser_1', 'railgun_1'], utilities: ['armour_1'] }).power;
    const oneGun = computeStats({ hullId: 'frigate', weapons: ['laser_1'], utilities: ['armour_1'] }).power;
    const noArmour = computeStats({ hullId: 'frigate', weapons: ['laser_1', 'railgun_1'], utilities: [] }).power;
    expect(unarmed).toBeGreaterThan(0);
    expect(unarmed).toBeLessThan(frigate / 4);
    expect(frigate).toBeGreaterThan(oneGun);
    expect(frigate).toBeGreaterThan(noArmour);
    const base = computeStats({ hullId: 'cruiser', weapons: ['laser_1', 'laser_1'], utilities: [] }).power;
    expect(computeStats({ hullId: 'cruiser', weapons: ['laser_1', 'laser_1'], utilities: ['pd_1'] }).power).toBeGreaterThan(base);
    expect(computeStats({ hullId: 'cruiser', weapons: ['laser_1', 'laser_1'], utilities: ['flak_1'] }).power).toBeGreaterThan(base);
    expect(computeStats({ hullId: 'cruiser', weapons: ['laser_1', 'laser_1'], utilities: ['engine_3'] }).power).toBeGreaterThan(base);
    // a dreadnought is worth more than a frigate, a later-era gun more than an early one
    expect(computeStats({ hullId: 'dreadnought', weapons: ['laser_1', 'railgun_1'], utilities: [] }).power).toBeGreaterThan(noArmour);
    expect(computeStats({ hullId: 'frigate', weapons: ['laser_3'], utilities: [] }).power)
      .toBeGreaterThan(computeStats({ hullId: 'frigate', weapons: ['laser_1'], utilities: [] }).power);
  });
});

describe('counter table', () => {
  it('matches the design document', () => {
    expect(COUNTER_TABLE.laser).toEqual({ shields: 1.5, armour: 0.5, hull: 1 });
    expect(COUNTER_TABLE.railgun).toEqual({ shields: 0.5, armour: 1.5, hull: 1 });
    expect(COUNTER_TABLE.missile).toEqual({ shields: 1, armour: 1, hull: 1 });
    expect(COUNTER_TABLE.fighter).toEqual({ shields: 1, armour: 1, hull: 1 });
    expect(weaponMultiplier('laser', 'shields')).toBe(1.5);
    expect(weaponMultiplier('railgun', 'armour')).toBe(1.5);
  });

  it('describeCounters teaches the weaknesses', () => {
    const text = describeCounters(computeStats({ hullId: 'cruiser', weapons: ['laser_1'], utilities: ['shield_1', 'shield_1'] })).join(' | ');
    expect(text).toMatch(/Lasers/);
    expect(text).toMatch(/Shield-heavy/);
    expect(text).toMatch(/No point defence/);
    expect(text).toMatch(/fighters/);
  });
});

describe('validateDesign', () => {
  const ok = { name: 'Raider', hullId: 'frigate' as const, weapons: ['laser_1', 'railgun_1'], utilities: ['armour_1'] };

  it('accepts a legal design, including empty slots', () => {
    const p = makePlayer();
    expect(validateDesign(p, ok)).toEqual([]);
    expect(validateDesign(p, { ...ok, weapons: ['laser_1'], utilities: [] })).toEqual([]);
    expect(validateDesign(p, { ...ok, weapons: ['', 'laser_1'], utilities: [''] })).toEqual([]);
  });

  it('rejects hulls that are locked or not designable', () => {
    const p = makePlayer();
    expect(validateDesign(p, { ...ok, hullId: 'cruiser' }).join(' ')).toMatch(/not been researched/);
    expect(validateDesign(p, { ...ok, hullId: 'outpost', weapons: [], utilities: [] }).length).toBeGreaterThan(0);
    expect(validateDesign(p, { ...ok, hullId: 'platform' }).length).toBeGreaterThan(0);
  });

  it('rejects locked, unknown or misplaced components', () => {
    const p = makePlayer();
    expect(validateDesign(p, { ...ok, weapons: ['laser_2'] }).join(' ')).toMatch(/not been researched/);
    expect(validateDesign(p, { ...ok, weapons: ['nope'] }).join(' ')).toMatch(/Unknown component/);
    expect(validateDesign(p, { ...ok, weapons: ['armour_1'] }).join(' ')).toMatch(/does not fit in a weapon slot/);
    expect(validateDesign(p, { ...ok, utilities: ['laser_1'] }).join(' ')).toMatch(/does not fit in a utility slot/);
  });

  it('enforces slot counts', () => {
    const p = makePlayer();
    expect(validateDesign(p, { ...ok, weapons: ['laser_1', 'laser_1', 'laser_1'] }).join(' ')).toMatch(/Too many weapons/);
    expect(validateDesign(p, { ...ok, utilities: ['armour_1', 'armour_1'] }).join(' ')).toMatch(/Too many utilities/);
  });

  it('allows fighters only on carriers', () => {
    const p = makePlayer();
    p.unlockedHulls.push('carrier', 'cruiser');
    p.unlockedComponents.push('fighter_1');
    expect(validateDesign(p, { name: 'A', hullId: 'cruiser', weapons: ['fighter_1'], utilities: [] }).join(' ')).toMatch(/only carriers/);
    expect(validateDesign(p, { name: 'B', hullId: 'carrier', weapons: ['fighter_1', 'laser_1'], utilities: [] })).toEqual([]);
  });

  it('enforces maxPerShip', () => {
    const p = makePlayer();
    p.unlockedHulls.push('destroyer');
    p.unlockedComponents.push('engine_1');
    expect(validateDesign(p, { name: 'A', hullId: 'destroyer', weapons: [], utilities: ['engine_1', 'engine_1'] }).join(' ')).toMatch(/Only 1/);
    expect(validateDesign(p, { name: 'A', hullId: 'destroyer', weapons: [], utilities: ['engine_1', 'armour_1'] })).toEqual([]);
  });

  it('needs a non-empty, unique name of at most 24 characters', () => {
    const p = makePlayer();
    expect(validateDesign(p, { ...ok, name: '   ' }).join(' ')).toMatch(/needs a name/);
    expect(validateDesign(p, { ...ok, name: 'x'.repeat(25) }).join(' ')).toMatch(/too long/);
    expect(validateDesign(p, { ...ok, name: 'x'.repeat(24) })).toEqual([]);
    expect(validateDesign(p, { ...ok, name: 'lancer' }).join(' ')).toMatch(/already have/); // starter frigate is "Lancer"
    p.designs.find((d) => d.name === 'Lancer')!.retired = true;
    expect(validateDesign(p, { ...ok, name: 'Lancer' })).toEqual([]);
  });
});

describe('createDesign / retireDesign / starterDesigns', () => {
  it('creates a design with a fresh d-id on the player', () => {
    const state = makeState();
    const d = createDesign(state, 0, { name: ' Raider ', hullId: 'frigate', weapons: ['laser_1', ''], utilities: ['armour_1'] });
    expect(d.id).toBe('d101');
    expect(d.name).toBe('Raider');
    expect(d.owner).toBe(0);
    expect(d.weapons).toEqual(['laser_1']);
    expect(state.players[0].designs).toContain(d);
    expect(state.players[1].designs).not.toContain(d);
  });

  it('throws with the list of problems for an illegal design', () => {
    const state = makeState();
    expect(() => createDesign(state, 0, { name: '', hullId: 'cruiser', weapons: [], utilities: [] })).toThrow(/name/);
    expect(state.players[0].designs).toHaveLength(4);
  });

  it('retires custom designs but never built-in ones', () => {
    const state = makeState();
    const d = createDesign(state, 0, { name: 'Raider', hullId: 'frigate', weapons: ['laser_1'], utilities: [] });
    expect(retireDesign(state, 0, 'p0-frigate')).toBe(false);
    expect(retireDesign(state, 1, d.id)).toBe(false); // not theirs
    expect(retireDesign(state, 0, d.id)).toBe(true);
    expect(d.retired).toBe(true);
    expect(retireDesign(state, 0, d.id)).toBe(false);
    expect(retireDesign(state, 0, 'missing')).toBe(false);
  });

  it('starter designs keep their fixed ids and are legal hull/part combinations', () => {
    const list = starterDesigns(2);
    expect(list.map((d) => d.id)).toEqual(['p2-scout', 'p2-outpost', 'p2-frigate', 'p2-platform']);
    for (const d of list) {
      expect(d.builtIn).toBe(true);
      expect(d.owner).toBe(2);
      expect(d.weapons.length).toBeLessThanOrEqual(HULLS[d.hullId].weaponSlots);
      expect(d.utilities.length).toBeLessThanOrEqual(HULLS[d.hullId].utilitySlots);
      for (const c of [...d.weapons, ...d.utilities]) expect(COMPONENTS[c]).toBeDefined();
    }
    const p = makePlayer();
    expect(validateDesign(p, { name: 'Copy', hullId: 'frigate', weapons: list[2].weapons, utilities: list[2].utilities })).toEqual([]);
  });
});

describe('platformDesign', () => {
  it('returns the player\'s platform design refreshed with the best unlocked parts', () => {
    const p = makePlayer(1);
    const before = platformDesign(p);
    expect(before.id).toBe('p1-platform');
    expect(before).toBe(p.designs.find((d) => d.id === 'p1-platform'));
    expect(before.weapons).toEqual(['laser_1', 'railgun_1', 'laser_1']);
    expect(before.utilities).toContain('armour_1');
    expect(before.utilities.length).toBeLessThanOrEqual(HULLS.platform.utilitySlots);

    p.unlockedComponents.push('laser_2', 'laser_3', 'railgun_2', 'missile_1', 'pd_1', 'shield_2', 'armour_2');
    const after = platformDesign(p);
    expect(after).toBe(before);
    expect(after.weapons).toEqual(['laser_3', 'railgun_2', 'missile_1']);
    expect(after.utilities.sort()).toEqual(['armour_2', 'pd_1', 'shield_2']);
    expect(computeStats(after).pointDefence).toBe(1);
    expect(computeStats(after).tacticalSpeed).toBe(0);
  });

  it('re-creates the design if it is missing', () => {
    const p = makePlayer(0);
    p.designs = p.designs.filter((d) => d.hullId !== 'platform');
    expect(platformDesign(p).id).toBe('p0-platform');
    expect(p.designs.some((d) => d.id === 'p0-platform')).toBe(true);
  });
});

describe('shipStats / fleetPower', () => {
  function withFleet(): { state: GameState; fleet: Fleet; ships: Ship[] } {
    const state = makeState();
    const stats = computeStats(state.players[0].designs[2]);
    const ships: Ship[] = [1, 2].map((i) => ({ id: `s${i}`, owner: 0, designId: 'p0-frigate', name: `F${i}`, hull: stats.hull, armour: stats.armour, fleetId: 'f1', kills: 0 }));
    for (const s of ships) state.ships[s.id] = s;
    const fleet: Fleet = { id: 'f1', owner: 0, name: 'Fleet', hex: { q: 0, r: 0 }, shipIds: ['s1', 's2'], movesLeft: 0, path: null };
    state.fleets.f1 = fleet;
    return { state, fleet, ships };
  }

  it('shipStats resolves the ship\'s design and throws for an unknown one', () => {
    const { state, ships } = withFleet();
    expect(shipStats(state, ships[0])).toEqual(computeStats(state.players[0].designs[2]));
    expect(() => shipStats(state, { ...ships[0], designId: 'zzz' })).toThrow();
  });

  it('fleetPower sums ship power and scales with remaining health', () => {
    const { state, fleet, ships } = withFleet();
    const one = computeStats(state.players[0].designs[2]).power;
    expect(fleetPower(state, fleet)).toBe(one * 2);
    ships[0].hull = 1;
    ships[0].armour = 0;
    const damaged = fleetPower(state, fleet);
    expect(damaged).toBeLessThan(one * 2);
    expect(damaged).toBeGreaterThan(one);
    fleet.shipIds.push('ghost'); // dangling ids are ignored
    expect(fleetPower(state, fleet)).toBe(damaged);
    expect(fleetPower(state, { ...fleet, shipIds: [] })).toBe(0);
  });
});
