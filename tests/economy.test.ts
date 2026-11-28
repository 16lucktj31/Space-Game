import { beforeEach, describe, expect, it, vi } from 'vitest';

// Other agents' modules may still be stubs — replace exactly the functions economy.ts calls.
vi.mock('../src/core/movement', async (orig) => {
  const actual = await orig<typeof import('../src/core/movement')>();
  const helpers = await import('./helpers');
  return {
    ...actual,
    spawnShip: vi.fn((state, owner, designId, hex) => {
      const fleet = helpers.addFleet(state, owner, hex, [designId]);
      return state.ships[fleet.shipIds[0]];
    }),
    removeShip: vi.fn((state, shipId) => {
      const ship = state.ships[shipId];
      if (!ship) return;
      const fleet = state.fleets[ship.fleetId];
      if (fleet) {
        fleet.shipIds = fleet.shipIds.filter((s: string) => s !== shipId);
        if (fleet.shipIds.length === 0) delete state.fleets[fleet.id];
      }
      delete state.ships[shipId];
    }),
  };
});
vi.mock('../src/core/research', async (orig) => ({
  ...(await orig<typeof import('../src/core/research')>()),
  playerBonuses: vi.fn(),
  processResearch: vi.fn(),
}));
vi.mock('../src/core/victory', async (orig) => ({
  ...(await orig<typeof import('../src/core/victory')>()),
  checkElimination: vi.fn(),
  recordProjectBuilt: vi.fn(),
}));
vi.mock('../src/core/visibility', async (orig) => ({
  ...(await orig<typeof import('../src/core/visibility')>()),
  recomputeVisibility: vi.fn(),
}));
vi.mock('../src/core/diplomacy', async (orig) => ({
  ...(await orig<typeof import('../src/core/diplomacy')>()),
  addAttitude: vi.fn(),
}));

import { BUILDINGS, PROJECTS } from '../src/core/data/buildings';
import { HULLS } from '../src/core/data/hulls';
import { computeStats, starterDesigns } from '../src/core/designs';
import { addAttitude } from '../src/core/diplomacy';
import {
  bankruptTurns, buildOptions, CAPITAL_YIELDS, captureSystem, colonyYields, countBuilding, dequeue, enqueue,
  foundColony, hasBuiltProject, maxBuildingSlots, MAX_QUEUE_LENGTH, moveQueueItem, platformCount, playerIncome,
  playerUpkeep, processEconomy, queueItemTurns, rushCost, rushItem,
} from '../src/core/economy';
import { removeShip, spawnShip } from '../src/core/movement';
import { playerBonuses, processResearch } from '../src/core/research';
import { getDesign } from '../src/core/state';
import { checkElimination, recordProjectBuilt } from '../src/core/victory';
import { recomputeVisibility } from '../src/core/visibility';
import type { GameState, TechBonus } from '../src/core/types';
import { addDesign, addFleet, addSystem, makeTestState, planet, shipsOf } from './helpers';

const NO_BONUS: Required<TechBonus> = { creditsPct: 0, productionPct: 0, researchPct: 0, sensorRange: 0, repairRate: 0, buildingSlots: 0 };
const bonuses = (b: Partial<TechBonus> = {}) => vi.mocked(playerBonuses).mockReturnValue({ ...NO_BONUS, ...b });

// Test capital: planets 7/8/4 + capital bonus + shipyard (+1 production)
/** Upkeep numbers come from the data files so balance tuning does not break these tests. */
const UP = {
  yard: BUILDINGS.shipyard.upkeep, scout: HULLS.scout.upkeep, frigate: HULLS.frigate.upkeep, cruiser: HULLS.cruiser.upkeep,
};
const HUB = BUILDINGS.trade_hub.yields?.credits ?? 0;

const CAP = {
  credits: 7 + CAPITAL_YIELDS.credits,
  production: 8 + CAPITAL_YIELDS.production + 1,
  research: 4 + CAPITAL_YIELDS.research,
};

let state: GameState;
beforeEach(() => {
  vi.clearAllMocks();
  bonuses();
  state = makeTestState({ players: 3 });
});

const queueOf = (id: string) => state.systems[id].colony!.queue;
const eventsOf = (pid: number, type: string) => state.events.filter((e) => e.player === pid && e.type === type);

describe('foundColony', () => {
  it('creates an empty colony', () => {
    const sys = addSystem(state, { q: 0, r: 0 });
    state.turn = 7;
    foundColony(state, sys.id, 1);
    expect(sys.owner).toBe(1);
    expect(sys.colony).toEqual({ buildings: [], queue: [], isCapital: false, foundedTurn: 7 });
    expect(state.players[1].capitalSystemId).toBe('home1');
  });
  it('gives a capital a shipyard', () => {
    const sys = addSystem(state, { q: 0, r: 0 });
    foundColony(state, sys.id, 0, true);
    expect(sys.colony).toMatchObject({ buildings: ['shipyard'], isCapital: true });
    expect(state.players[0].capitalSystemId).toBe(sys.id);
  });
});

describe('colonyYields', () => {
  it('is zero for unowned or unknown systems', () => {
    const sys = addSystem(state, { q: 0, r: 0 });
    expect(colonyYields(state, sys.id)).toEqual({ credits: 0, production: 0, research: 0 });
    expect(colonyYields(state, 'nope')).toEqual({ credits: 0, production: 0, research: 0 });
  });
  it('sums planets and flat building yields', () => {
    const sys = addSystem(state, { q: 0, r: 0 }, {
      owner: 0, planets: [planet(2, 3, 1), planet(1, 1.5, 0)], buildings: ['mine', 'mine', 'research_lab', 'trade_hub'],
    });
    expect(colonyYields(state, sys.id)).toEqual({ credits: 3 + HUB, production: 10.5, research: 4 });
  });
  it('adds the capital bonus', () => {
    expect(colonyYields(state, 'home0')).toEqual(CAP);
  });
  it('applies building and tech percentages additively per resource', () => {
    const sys = addSystem(state, { q: 0, r: 0 }, { owner: 0, planets: [planet(10, 10, 10)], buildings: ['orbital_foundry'] });
    bonuses({ productionPct: 15, researchPct: 10 });
    // production 10 × (1 + (25 + 15)/100) = 14 ; research 10 × 1.1 = 11
    expect(colonyYields(state, sys.id)).toEqual({ credits: 10, production: 14, research: 11 });
    expect(vi.mocked(playerBonuses)).toHaveBeenCalledWith(state, 0);
  });
  it('multiplies AI yields by the difficulty modifier, never the human', () => {
    for (const [difficulty, mult] of [['easy', 0.75], ['hard', 1.3]] as const) {
      const s = makeTestState({ players: 2, difficulty });
      const human = addSystem(s, { q: 0, r: 0 }, { owner: 0, planets: [planet(10, 10, 10)] });
      const ai = addSystem(s, { q: 1, r: 0 }, { owner: 1, planets: [planet(10, 10, 10)] });
      expect(colonyYields(s, human.id).credits).toBe(10);
      expect(colonyYields(s, ai.id)).toEqual({ credits: 10 * mult, production: 10 * mult, research: 10 * mult });
    }
  });
  it('rounds to one decimal', () => {
    const s = makeTestState({ players: 2, difficulty: 'easy' });
    const ai = addSystem(s, { q: 1, r: 0 }, { owner: 1, planets: [planet(3.3, 1, 0.5)] });
    expect(colonyYields(s, ai.id)).toEqual({ credits: 2.5, production: 0.8, research: 0.4 });
  });
});

describe('slots and counts', () => {
  it('slots = base + planet sizes + tech bonus', () => {
    expect(maxBuildingSlots(state, state.systems.home0)).toBe(2 + 3 + 1);
    bonuses({ buildingSlots: 2 });
    expect(maxBuildingSlots(state, state.systems.home0)).toBe(8);
    const free = addSystem(state, { q: 0, r: 0 }, { planets: [planet(1, 1, 1, 1)] });
    expect(maxBuildingSlots(state, free)).toBe(3);
  });
  it('countBuilding and platformCount', () => {
    const sys = state.systems.home0;
    sys.colony!.buildings.push('mine', 'defence_platform', 'defence_platform');
    state.players[0].unlockedBuildings.push('defence_platform');
    enqueue(state, 'home0', 'building', 'mine');
    expect(countBuilding(sys, 'mine')).toBe(1);
    expect(countBuilding(sys, 'mine', true)).toBe(2);
    expect(platformCount(sys)).toBe(3); // two built + the capital's free home-guard platform
    expect(platformCount(addSystem(state, { q: 0, r: 0 }))).toBe(0);
  });
});

describe('buildOptions', () => {
  it('lists starter ships and unlocked buildings with costs and turn estimates', () => {
    const opts = buildOptions(state, 'home0');
    const refs = opts.map((o) => o.ref);
    expect(refs).toEqual(['p0-scout', 'p0-outpost', 'p0-frigate', 'shipyard', 'mine', 'research_lab']);
    const scout = opts.find((o) => o.ref === 'p0-scout')!;
    expect(scout).toMatchObject({ kind: 'ship', name: 'Pathfinder', cost: 52, available: true });
    expect(scout.turns).toBe(Math.ceil(52 / CAP.production));
    expect(opts.find((o) => o.ref === 'mine')).toMatchObject({ kind: 'building', cost: 50, available: true });
    expect(opts.every((o) => o.ref !== 'p0-platform')).toBe(true);
  });
  it('hides retired designs and locked hulls, never offers other players designs', () => {
    getDesign(state, 'p0-frigate')!.retired = true;
    state.players[0].designs.push({ id: 'big', owner: 0, name: 'Big', hullId: 'cruiser', weapons: [], utilities: [] });
    const refs = buildOptions(state, 'home0').map((o) => o.ref);
    expect(refs).not.toContain('p0-frigate');
    expect(refs).not.toContain('big');
    expect(refs).not.toContain('p1-scout');
    state.players[0].unlockedHulls.push('cruiser');
    expect(buildOptions(state, 'home0').map((o) => o.ref)).toContain('big');
  });
  it('disables ships without a shipyard', () => {
    const sys = addSystem(state, { q: 0, r: 0 }, { owner: 0 });
    const opts = buildOptions(state, sys.id);
    expect(opts.find((o) => o.ref === 'p0-scout')).toMatchObject({ available: false, reason: 'Needs a Shipyard' });
    expect(opts.find((o) => o.ref === 'shipyard')).toMatchObject({ available: true });
    expect(enqueue(state, sys.id, 'ship', 'p0-scout')).toBe(false);
  });
  it('reports Maximum built (queued counts)', () => {
    expect(buildOptions(state, 'home0').find((o) => o.ref === 'shipyard')).toMatchObject({ available: false, reason: 'Maximum built' });
    const sys = addSystem(state, { q: 0, r: 0 }, { owner: 0 });
    expect(enqueue(state, sys.id, 'building', 'shipyard')).toBe(true);
    expect(buildOptions(state, sys.id).find((o) => o.ref === 'shipyard')).toMatchObject({ available: false, reason: 'Maximum built' });
    expect(enqueue(state, sys.id, 'building', 'shipyard')).toBe(false);
  });
  it('reports No free building slots (queued counts)', () => {
    const sys = addSystem(state, { q: 0, r: 0 }, { owner: 0, planets: [planet(1, 1, 1, 1)], buildings: ['mine', 'mine'] });
    expect(enqueue(state, sys.id, 'building', 'research_lab')).toBe(true); // 3rd of 3 slots
    const opts = buildOptions(state, sys.id);
    expect(opts.find((o) => o.ref === 'research_lab')).toMatchObject({ available: false, reason: 'No free building slots' });
    expect(opts.find((o) => o.ref === 'mine')).toMatchObject({ available: false, reason: 'No free building slots' });
    expect(enqueue(state, sys.id, 'building', 'mine')).toBe(false);
  });
  it('gives Infinity turns when the colony has no production', () => {
    const sys = addSystem(state, { q: 0, r: 0 }, { owner: 0, planets: [planet(1, 0, 0)] });
    expect(buildOptions(state, sys.id).find((o) => o.ref === 'mine')!.turns).toBe(Infinity);
  });
  it('offers the Dyson Sphere once unlocked, one per empire', () => {
    expect(buildOptions(state, 'home0').some((o) => o.kind === 'project')).toBe(false);
    state.players[0].unlockedProjects.push('dyson_sphere');
    const other = addSystem(state, { q: 0, r: 0 }, { owner: 0 });
    expect(buildOptions(state, other.id).find((o) => o.kind === 'project')).toMatchObject({
      ref: 'dyson_sphere', cost: PROJECTS.dyson_sphere.cost, available: true,
    });
    expect(enqueue(state, other.id, 'project', 'dyson_sphere')).toBe(true);
    expect(buildOptions(state, 'home0').find((o) => o.kind === 'project')).toMatchObject({ available: false, reason: 'Already under construction' });
    expect(enqueue(state, 'home0', 'project', 'dyson_sphere')).toBe(false);
  });
  it('is empty for unowned systems', () => {
    expect(buildOptions(state, addSystem(state, { q: 0, r: 0 }).id)).toEqual([]);
  });
});

describe('queue operations', () => {
  it('enqueue stores the cost and rejects unknown / locked things', () => {
    expect(enqueue(state, 'home0', 'ship', 'p0-frigate')).toBe(true);
    expect(queueOf('home0')[0]).toMatchObject({ kind: 'ship', ref: 'p0-frigate', progress: 0, cost: computeStats(getDesign(state, 'p0-frigate')!).cost });
    expect(enqueue(state, 'home0', 'ship', 'p1-frigate')).toBe(false);
    expect(enqueue(state, 'home0', 'ship', 'p0-platform')).toBe(false);
    expect(enqueue(state, 'home0', 'building', 'trade_hub')).toBe(false); // not researched
    expect(enqueue(state, 'home0', 'building', 'nonsense')).toBe(false);
    expect(enqueue(state, 'home0', 'project', 'dyson_sphere')).toBe(false);
    expect(enqueue(state, 'missing', 'building', 'mine')).toBe(false);
    expect(queueOf('home0')).toHaveLength(1);
  });
  it('caps the queue length', () => {
    for (let i = 0; i < MAX_QUEUE_LENGTH; i++) expect(enqueue(state, 'home0', 'ship', 'p0-scout')).toBe(true);
    expect(enqueue(state, 'home0', 'ship', 'p0-scout')).toBe(false);
    expect(buildOptions(state, 'home0').find((o) => o.ref === 'p0-scout')).toMatchObject({ available: false, reason: 'Queue is full' });
  });
  it('dequeue and moveQueueItem', () => {
    enqueue(state, 'home0', 'ship', 'p0-scout');
    enqueue(state, 'home0', 'building', 'mine');
    enqueue(state, 'home0', 'ship', 'p0-frigate');
    const [a, b, c] = queueOf('home0').map((q) => q.id);
    expect(moveQueueItem(state, 'home0', a, -1)).toBe(false);
    expect(moveQueueItem(state, 'home0', c, 1)).toBe(false);
    expect(moveQueueItem(state, 'home0', 'zzz', 1)).toBe(false);
    expect(moveQueueItem(state, 'home0', c, -1)).toBe(true);
    expect(queueOf('home0').map((q) => q.id)).toEqual([a, c, b]);
    expect(moveQueueItem(state, 'home0', a, 1)).toBe(true);
    expect(queueOf('home0').map((q) => q.id)).toEqual([c, a, b]);
    expect(dequeue(state, 'home0', a)).toBe(true);
    expect(dequeue(state, 'home0', a)).toBe(false);
    expect(queueOf('home0').map((q) => q.id)).toEqual([c, b]);
  });
  it('queueItemTurns counts the items ahead', () => {
    enqueue(state, 'home0', 'building', 'mine'); // 50
    enqueue(state, 'home0', 'ship', 'p0-scout'); // 52
    const [a, b] = queueOf('home0').map((q) => q.id);
    expect(queueItemTurns(state, 'home0', a)).toBe(Math.ceil(50 / CAP.production));
    expect(queueItemTurns(state, 'home0', b)).toBe(Math.ceil(102 / CAP.production));
    expect(queueItemTurns(state, 'home0', 'zzz')).toBe(Infinity);
  });
});

describe('rush', () => {
  it('costs RUSH_COST_PER_POINT per missing point, rounded up', () => {
    enqueue(state, 'home0', 'building', 'mine');
    const item = queueOf('home0')[0];
    expect(rushCost(state, 'home0', item.id)).toBe(100);
    item.progress = 20.3;
    expect(rushCost(state, 'home0', item.id)).toBe(60); // 29.7 × 2 = 59.4
    expect(rushCost(state, 'home0', 'zzz')).toBe(Infinity);
  });
  it('needs enough credits', () => {
    enqueue(state, 'home0', 'building', 'mine');
    const id = queueOf('home0')[0].id;
    state.players[0].credits = 99;
    expect(rushItem(state, 'home0', id)).toBe(false);
    expect(queueOf('home0')).toHaveLength(1);
    expect(state.players[0].credits).toBe(99);
  });
  it('pays and delivers a building immediately, from anywhere in the queue', () => {
    enqueue(state, 'home0', 'ship', 'p0-scout');
    enqueue(state, 'home0', 'building', 'mine');
    const id = queueOf('home0')[1].id;
    state.players[0].credits = 130;
    expect(rushItem(state, 'home0', id)).toBe(true);
    expect(state.players[0].credits).toBe(30);
    expect(state.systems.home0.colony!.buildings).toEqual(['shipyard', 'mine']);
    expect(queueOf('home0').map((q) => q.ref)).toEqual(['p0-scout']);
    expect(eventsOf(0, 'building_built')).toHaveLength(1);
    expect(recomputeVisibility).toHaveBeenCalledWith(state, 0);
  });
  it('delivers a rushed ship through spawnShip', () => {
    enqueue(state, 'home0', 'ship', 'p0-scout');
    state.players[0].credits = 500;
    expect(rushItem(state, 'home0', queueOf('home0')[0].id)).toBe(true);
    expect(spawnShip).toHaveBeenCalledWith(state, 0, 'p0-scout', state.systems.home0.hex);
    expect(state.players[0].stats.shipsBuilt).toBe(1);
    expect(state.players[0].credits).toBe(500 - 104);
  });
  it('cannot rush megaprojects or stale items', () => {
    state.players[0].unlockedProjects.push('dyson_sphere');
    state.players[0].credits = 1e6;
    enqueue(state, 'home0', 'project', 'dyson_sphere');
    enqueue(state, 'home0', 'ship', 'p0-scout');
    const [proj, ship] = queueOf('home0').map((q) => q.id);
    expect(rushCost(state, 'home0', proj)).toBe(Infinity);
    expect(rushItem(state, 'home0', proj)).toBe(false);
    getDesign(state, 'p0-scout')!.retired = true;
    expect(rushItem(state, 'home0', ship)).toBe(false);
    expect(state.players[0].credits).toBe(1e6);
  });
});

describe('processEconomy — income and upkeep', () => {
  it('adds colony credits minus ship and building upkeep and stores lastIncome', () => {
    addFleet(state, 0, { q: -3, r: 0 }, ['p0-scout', 'p0-scout']);
    enqueue(state, 'home0', 'building', 'mine');
    state.players[0].credits = 120;
    const forecast = playerIncome(state, 0);
    const upkeep = UP.yard + 2 * UP.scout;
    expect(forecast).toEqual({ credits: CAP.credits, production: CAP.production, research: CAP.research, upkeep, net: CAP.credits - upkeep });
    expect(playerUpkeep(state, 0)).toBe(upkeep);
    expect(state.players[0].credits).toBe(120); // playerIncome does not mutate
    processEconomy(state, 0);
    expect(state.players[0].credits).toBe(120 + CAP.credits - upkeep);
    expect(state.players[0].lastIncome).toEqual(forecast);
    expect(processResearch).toHaveBeenCalledWith(state, 0, CAP.research);
  });
  it('a fresh capital with two scouts has positive net income', () => {
    addFleet(state, 0, { q: -3, r: 0 }, ['p0-scout']);
    addFleet(state, 0, { q: -3, r: 0 }, ['p0-scout']);
    expect(playerIncome(state, 0).net).toBeGreaterThan(0);
  });
  it('converts production to credits at 4:1 when the queue is empty', () => {
    state.players[0].credits = 0;
    const inc = playerIncome(state, 0);
    expect(inc.credits).toBe(CAP.credits + CAP.production / 4);
    processEconomy(state, 0);
    expect(state.players[0].credits).toBe(CAP.credits + CAP.production / 4 - UP.yard);
    expect(state.players[0].lastIncome.net).toBe(CAP.credits + CAP.production / 4 - UP.yard);
  });
  it('skips dead players entirely', () => {
    state.players[1].alive = false;
    state.players[1].credits = 50;
    enqueue(state, 'home1', 'building', 'mine');
    processEconomy(state, 1);
    expect(state.players[1].credits).toBe(50);
    expect(queueOf('home1')[0].progress).toBe(0);
    expect(processResearch).not.toHaveBeenCalled();
    expect(playerIncome(state, 1)).toEqual({ credits: 0, production: 0, research: 0, upkeep: 0, net: 0 });
  });
  it('handles a player with no colonies', () => {
    state.systems.home2.owner = null;
    state.systems.home2.colony = null;
    addFleet(state, 2, { q: 0, r: 0 }, ['p2-scout']);
    state.players[2].credits = 10;
    processEconomy(state, 2);
    expect(state.players[2].credits).toBe(10 - UP.scout);
    expect(state.players[2].lastIncome).toEqual({ credits: 0, production: 0, research: 0, upkeep: UP.scout, net: -UP.scout });
  });
});

describe('processEconomy — bankruptcy', () => {
  const BROKE_FRIGATES = Math.ceil((CAP.credits + 5) / UP.frigate);
  const BROKE_UPKEEP = BROKE_FRIGATES * UP.frigate + UP.cruiser + UP.yard;
  const makeBroke = () => {
    // enough frigates that upkeep clearly exceeds the capital's credits, plus one cruiser
    addFleet(state, 0, { q: 0, r: 0 }, Array(BROKE_FRIGATES).fill('p0-frigate'));
    addDesign(state, 0, 'p0-cruiser', 'cruiser');
    addFleet(state, 0, { q: 1, r: 0 }, ['p0-cruiser']); // the most expensive ship
    state.players[0].credits = 3;
    state.players[0].unlockedProjects.push('dyson_sphere');
    enqueue(state, 'home0', 'project', 'dyson_sphere'); // something big to pour production into
  };
  it('zeroes credits, halves production and warns', () => {
    makeBroke();
    const forecast = playerIncome(state, 0);
    expect(forecast.production).toBe(CAP.production / 2);
    expect(forecast.net).toBe(CAP.credits - BROKE_UPKEEP);
    processEconomy(state, 0);
    expect(state.players[0].credits).toBe(0);
    expect(queueOf('home0')[0].progress).toBe(CAP.production / 2);
    expect(eventsOf(0, 'economy').map((e) => e.text)).toEqual(['Treasury empty — production halved']);
    expect(bankruptTurns(state, 0)).toBe(1);
    expect(state.players[0].lastIncome.production).toBe(CAP.production / 2);
    expect(removeShip).not.toHaveBeenCalled();
  });
  it('does not trigger while the treasury can cover the deficit', () => {
    makeBroke();
    state.players[0].credits = 100;
    processEconomy(state, 0);
    expect(state.players[0].credits).toBe(100 + CAP.credits - BROKE_UPKEEP);
    expect(queueOf('home0')[0].progress).toBe(CAP.production);
    expect(bankruptTurns(state, 0)).toBe(0);
  });
  it('scraps the costliest ship on the third bankrupt turn in a row', () => {
    makeBroke();
    processEconomy(state, 0);
    processEconomy(state, 0);
    expect(removeShip).not.toHaveBeenCalled();
    const cruiser = Object.values(state.ships).find((s) => s.designId === 'p0-cruiser')!;
    processEconomy(state, 0);
    expect(removeShip).toHaveBeenCalledTimes(1);
    expect(removeShip).toHaveBeenCalledWith(state, cruiser.id);
    expect(state.ships[cruiser.id]).toBeUndefined();
    expect(eventsOf(0, 'economy')).toHaveLength(4);
  });
  it('resets the streak after a solvent turn', () => {
    makeBroke();
    processEconomy(state, 0);
    processEconomy(state, 0);
    state.players[0].credits = 500;
    processEconomy(state, 0);
    expect(bankruptTurns(state, 0)).toBe(0);
    state.players[0].credits = 0;
    processEconomy(state, 0);
    expect(bankruptTurns(state, 0)).toBe(1);
    expect(removeShip).not.toHaveBeenCalled();
  });
});

describe('processEconomy — build queue', () => {
  it('pours production into the first item only', () => {
    enqueue(state, 'home0', 'building', 'mine');
    enqueue(state, 'home0', 'building', 'research_lab');
    processEconomy(state, 0);
    expect(queueOf('home0').map((q) => q.progress)).toEqual([CAP.production, 0]);
    expect(recomputeVisibility).not.toHaveBeenCalled();
  });
  it('completes a building and carries the overflow into the next item', () => {
    enqueue(state, 'home0', 'building', 'mine');
    enqueue(state, 'home0', 'building', 'research_lab');
    queueOf('home0')[0].progress = 45;
    processEconomy(state, 0);
    expect(state.systems.home0.colony!.buildings).toEqual(['shipyard', 'mine']);
    expect(queueOf('home0')).toHaveLength(1);
    expect(queueOf('home0')[0]).toMatchObject({ ref: 'research_lab', progress: 45 + CAP.production - 50 });
    expect(eventsOf(0, 'building_built')).toHaveLength(1);
    expect(recomputeVisibility).toHaveBeenCalledTimes(1);
    expect(recomputeVisibility).toHaveBeenCalledWith(state, 0);
  });
  it('completes a ship via spawnShip at the system hex', () => {
    enqueue(state, 'home0', 'ship', 'p0-scout');
    queueOf('home0')[0].progress = 51;
    processEconomy(state, 0);
    expect(spawnShip).toHaveBeenCalledTimes(1);
    expect(spawnShip).toHaveBeenCalledWith(state, 0, 'p0-scout', { q: -3, r: 0 });
    expect(state.players[0].stats.shipsBuilt).toBe(1);
    expect(eventsOf(0, 'ship_built')[0]).toMatchObject({ hex: { q: -3, r: 0 } });
    expect(eventsOf(0, 'ship_built')[0].text).toContain('Pathfinder');
    expect(Object.values(state.ships)).toHaveLength(1);
  });
  it('completes a project and reports it to victory', () => {
    state.players[0].unlockedProjects.push('dyson_sphere');
    enqueue(state, 'home0', 'project', 'dyson_sphere');
    queueOf('home0')[0].progress = PROJECTS.dyson_sphere.cost - 1;
    processEconomy(state, 0);
    expect(recordProjectBuilt).toHaveBeenCalledWith(state, 0, 'dyson_sphere');
    expect(eventsOf(0, 'project_built')).toHaveLength(1);
    expect(hasBuiltProject(state, 0, 'dyson_sphere')).toBe(true);
    expect(buildOptions(state, 'home0').find((o) => o.kind === 'project')).toMatchObject({ available: false, reason: 'Already built' });
    expect(JSON.parse(JSON.stringify(state))).toEqual(state); // still plain JSON
  });
  it('finishes at most three items per colony per turn', () => {
    const sys = addSystem(state, { q: 0, r: 0 }, { owner: 0, planets: [planet(0, 500, 0, 3), planet(0, 0, 0, 3), planet(0, 0, 0, 3)] });
    for (const b of ['mine', 'mine', 'mine', 'research_lab', 'research_lab']) expect(enqueue(state, sys.id, 'building', b)).toBe(true);
    processEconomy(state, 0);
    expect(sys.colony!.buildings).toEqual(['mine', 'mine', 'mine']);
    expect(sys.colony!.queue).toHaveLength(2);
    expect(sys.colony!.queue[0].progress).toBe(350);
    processEconomy(state, 0);
    expect(sys.colony!.buildings).toHaveLength(5);
    expect(sys.colony!.queue).toHaveLength(0);
  });
  it('turns overflow into credits when the queue runs dry', () => {
    enqueue(state, 'home0', 'building', 'mine');
    queueOf('home0')[0].progress = 46; // needs 4, leaves CAP.production - 4
    state.players[0].credits = 0;
    processEconomy(state, 0);
    expect(state.players[0].credits).toBe(CAP.credits - UP.yard + (CAP.production - 4) / 4);
  });
  it('drops items for retired or deleted designs and keeps going', () => {
    enqueue(state, 'home0', 'ship', 'p0-frigate');
    enqueue(state, 'home0', 'ship', 'p0-scout');
    enqueue(state, 'home0', 'building', 'mine');
    queueOf('home0')[0].progress = 30;
    getDesign(state, 'p0-frigate')!.retired = true;
    state.players[0].designs = state.players[0].designs.filter((d) => d.id !== 'p0-scout');
    processEconomy(state, 0);
    expect(queueOf('home0')).toHaveLength(1);
    expect(queueOf('home0')[0]).toMatchObject({ ref: 'mine', progress: CAP.production });
    expect(spawnShip).not.toHaveBeenCalled();
    expect(eventsOf(0, 'info')).toHaveLength(2);
  });
  it('drops buildings that are already at their maximum', () => {
    const sys = addSystem(state, { q: 0, r: 0 }, { owner: 0 });
    enqueue(state, sys.id, 'building', 'shipyard');
    sys.colony!.buildings.push('shipyard');
    processEconomy(state, 0);
    expect(sys.colony!.queue).toHaveLength(0);
    expect(sys.colony!.buildings).toEqual(['shipyard']);
  });
  it('leaves a zero-production colony alone', () => {
    const sys = addSystem(state, { q: 0, r: 0 }, { owner: 0, planets: [planet(1, 0, 0)] });
    enqueue(state, sys.id, 'building', 'mine');
    processEconomy(state, 0);
    expect(sys.colony!.queue[0].progress).toBe(0);
  });
});

describe('processEconomy — repairs', () => {
  const damaged = (hex: { q: number; r: number }, design = 'p0-frigate') => {
    const ship = shipsOf(state, addFleet(state, 0, hex, [design]))[0];
    ship.hull = 10;
    ship.armour = 0;
    return ship;
  };
  // read live numbers from the design so balance tuning never breaks these tests
  const FR = computeStats(starterDesigns(0).find((d) => d.id === 'p0-frigate')!);
  const POOL = FR.hull + FR.armour;
  const step = (rate: number) => Math.max(1, Math.round(POOL * rate));
  it('repairs 25% at a shipyard colony, hull first', () => {
    const ship = damaged({ q: -3, r: 0 });
    processEconomy(state, 0);
    expect(ship.hull).toBe(10 + step(0.25));
    expect(ship.armour).toBe(0);
  });
  it('repairs 10% at a colony without a shipyard, plus the tech bonus', () => {
    const sys = addSystem(state, { q: 0, r: 0 }, { owner: 0 });
    const ship = damaged(sys.hex);
    processEconomy(state, 0);
    expect(ship.hull).toBe(10 + step(0.1));
    bonuses({ repairRate: 0.1 });
    processEconomy(state, 0);
    expect(ship.hull).toBe(10 + step(0.1) + step(0.2));
  });
  it('spills from hull into armour and caps at the maximum', () => {
    const ship = damaged({ q: -3, r: 0 });
    ship.hull = FR.hull - 10;
    processEconomy(state, 0); // 10 to hull, the rest to armour
    expect(ship).toMatchObject({ hull: FR.hull, armour: Math.min(FR.armour, step(0.25) - 10) });
    for (let i = 0; i < 6; i++) processEconomy(state, 0);
    expect(ship).toMatchObject({ hull: FR.hull, armour: FR.armour });
  });
  it('does not repair in deep space or at foreign colonies without repair drones', () => {
    const a = damaged({ q: 0, r: 0 });
    const b = damaged({ q: 3, r: 0 }); // player 1's capital
    processEconomy(state, 0);
    expect(a.hull).toBe(10);
    expect(b.hull).toBe(10);
  });
  it('repair drones work anywhere and stack with colonies', () => {
    addDesign(state, 0, 'p0-medic', 'destroyer', [], ['repair_1']);
    const M = computeStats({ hullId: 'destroyer', weapons: [], utilities: ['repair_1'] });
    const mp = M.hull + M.armour;
    const away = damaged({ q: 0, r: 0 }, 'p0-medic');
    const docked = damaged({ q: -3, r: 0 }, 'p0-medic');
    state.players[0].credits = 1000;
    processEconomy(state, 0);
    expect(away.hull).toBe(10 + Math.round(mp * M.repair));
    expect(docked.hull).toBe(10 + Math.round(mp * (0.25 + M.repair)));
  });
  it('only repairs the player being processed', () => {
    const theirs = shipsOf(state, addFleet(state, 1, { q: 3, r: 0 }, ['p1-frigate']))[0];
    theirs.hull = 5;
    processEconomy(state, 0);
    expect(theirs.hull).toBe(5);
  });
});

describe('captureSystem', () => {
  it('transfers the colony, clears the queue and removes platforms', () => {
    const sys = addSystem(state, { q: 2, r: 0 }, { owner: 1, buildings: ['defence_platform', 'defence_platform'] });
    enqueue(state, sys.id, 'building', 'mine');
    captureSystem(state, sys.id, 0);
    expect(sys.owner).toBe(0);
    expect(sys.colony!.queue).toEqual([]);
    expect(sys.colony!.buildings).toEqual([]);
    expect(sys.colony!.isCapital).toBe(false);
    expect(eventsOf(0, 'system_captured')).toHaveLength(1);
    expect(eventsOf(1, 'system_lost')).toHaveLength(1);
    expect(addAttitude).toHaveBeenCalledWith(state, 1, 0, 'You conquered our colony', -30, 0.5);
    expect(checkElimination).toHaveBeenCalledWith(state);
    expect(recomputeVisibility).toHaveBeenCalledWith(state);
    expect(state.players[1].capitalSystemId).toBe('home1');
  });
  it('destroys roughly a quarter of the other buildings, deterministically from the seed', () => {
    const run = (seed: string) => {
      const s = makeTestState({ players: 2, seed });
      let lost = 0;
      for (let i = 0; i < 40; i++) {
        const sys = addSystem(s, { q: 0, r: 0 }, { owner: 1, buildings: ['mine', 'mine', 'mine', 'research_lab', 'defence_platform'] });
        captureSystem(s, sys.id, 0);
        expect(sys.colony!.buildings).not.toContain('defence_platform');
        lost += 4 - sys.colony!.buildings.length;
      }
      return lost;
    };
    const lost = run('CAPTURE');
    expect(lost).toBeGreaterThan(20); // expected 40 of 160
    expect(lost).toBeLessThan(60);
    expect(run('CAPTURE')).toBe(lost);
  });
  it('moves the loser capital to their best remaining colony', () => {
    addSystem(state, { q: 2, r: 0 }, { id: 'poor', owner: 1, planets: [planet(1, 1, 0)] });
    addSystem(state, { q: 2, r: 1 }, { id: 'rich', owner: 1, planets: [planet(5, 5, 5)] });
    captureSystem(state, 'home1', 0);
    expect(state.systems.home1.colony!.isCapital).toBe(false);
    expect(state.players[1].capitalSystemId).toBe('rich');
    expect(state.systems.rich.colony!.isCapital).toBe(true);
    expect(state.players[0].capitalSystemId).toBe('home0');
  });
  it('leaves the loser without a capital when it was their last colony', () => {
    captureSystem(state, 'home1', 2);
    expect(state.players[1].capitalSystemId).toBeNull();
    expect(state.systems.home1.owner).toBe(2);
    expect(checkElimination).toHaveBeenCalled();
  });
  it('is a no-op for the current owner and unknown systems', () => {
    captureSystem(state, 'home0', 0);
    captureSystem(state, 'missing', 0);
    expect(state.events).toHaveLength(0);
    expect(addAttitude).not.toHaveBeenCalled();
  });
  it('building upkeep follows the new owner', () => {
    expect(playerUpkeep(state, 2)).toBe(BUILDINGS.shipyard.upkeep);
    state.rngState = 1;
    captureSystem(state, 'home1', 2);
    const kept = state.systems.home1.colony!.buildings.length;
    const keptUpkeep = state.systems.home1.colony!.buildings.reduce((a, b) => a + BUILDINGS[b].upkeep, 0);
    expect(playerUpkeep(state, 2)).toBe(BUILDINGS.shipyard.upkeep + keptUpkeep);
    expect(kept).toBeGreaterThanOrEqual(0);
    expect(playerUpkeep(state, 1)).toBe(0);
  });
});
