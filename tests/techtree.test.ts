import { describe, expect, it } from 'vitest';
import { BUILDING_LIST, PROJECTS } from '../src/core/data/buildings';
import { COMPONENTS, COMPONENT_LIST } from '../src/core/data/components';
import { DESIGNABLE_HULLS, HULLS } from '../src/core/data/hulls';
import { BRANCHES, ERAS, FINAL_TECH, TECHS, TECH_LIST, branchRows, eraColumns, techLayout } from '../src/core/data/techs';
import {
  availableTechs, canResearch, chainCost, clearResearch, describeUnlocks, getTech, grantTech, playerBonuses,
  processResearch, queueResearch, researchChain, researchProgress, setResearch, techProgress, turnsToResearch,
  unqueueResearch,
} from '../src/core/research';
import type { Era, TechId } from '../src/core/types';
import { eventsFor, makeState } from './helpers-c';

const ERA_ORDER: Era[] = ['chemical', 'fusion', 'antimatter', 'exotic'];
const eraIdx = (id: TechId) => ERA_ORDER.indexOf(TECHS[id].era);

function ancestors(id: TechId, acc = new Set<TechId>()): Set<TechId> {
  for (const p of TECHS[id].prereqs) if (!acc.has(p)) { acc.add(p); ancestors(p, acc); }
  return acc;
}

describe('tech tree data', () => {
  it('has unique ids, a sensible size and matching lookup table', () => {
    const ids = TECH_LIST.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThanOrEqual(40);
    expect(ids.length).toBeLessThanOrEqual(50);
    expect(Object.keys(TECHS).sort()).toEqual([...ids].sort());
    expect(ERAS.map((e) => e.id)).toEqual(ERA_ORDER);
    expect(BRANCHES.map((b) => b.id)).toEqual(['weapons', 'defence', 'propulsion', 'economy', 'special']);
    for (const t of TECH_LIST) {
      expect(t.name.length).toBeGreaterThan(2);
      expect(t.description.length).toBeGreaterThan(10);
      expect(describeUnlocks(t).length, `${t.id} gives something`).toBeGreaterThan(0);
    }
  });

  it('covers every era × branch', () => {
    for (const e of ERAS) for (const b of BRANCHES) {
      expect(TECH_LIST.some((t) => t.era === e.id && t.branch === b.id), `${e.id}/${b.id}`).toBe(true);
    }
  });

  it('all prerequisites exist and the graph is acyclic', () => {
    for (const t of TECH_LIST) {
      for (const p of t.prereqs) expect(TECHS[p], `${t.id} needs ${p}`).toBeDefined();
      expect(new Set(t.prereqs).size).toBe(t.prereqs.length);
    }
    const state: Record<TechId, 0 | 1 | 2> = {};
    const visit = (id: TechId): void => {
      if (state[id] === 2) return;
      if (state[id] === 1) throw new Error(`cycle through ${id}`);
      state[id] = 1;
      for (const p of TECHS[id].prereqs) visit(p);
      state[id] = 2;
    };
    expect(() => TECH_LIST.forEach((t) => visit(t.id))).not.toThrow();
  });

  it('respects era ordering', () => {
    for (const t of TECH_LIST) {
      for (const p of t.prereqs) expect(eraIdx(p), `${t.id} ← ${p}`).toBeLessThanOrEqual(eraIdx(t.id));
      if (t.era !== 'chemical') {
        const prev = ERA_ORDER[eraIdx(t.id) - 1];
        expect([...ancestors(t.id)].some((a) => TECHS[a].era === prev), `${t.id} builds on the ${prev} era`).toBe(true);
      }
    }
  });

  it('costs fit their era', () => {
    const band: Record<Era, [number, number]> = { chemical: [30, 70], fusion: [120, 260], antimatter: [350, 650], exotic: [800, 1400] };
    for (const t of TECH_LIST) {
      if (t.id === FINAL_TECH) continue;
      expect(t.cost, t.id).toBeGreaterThanOrEqual(band[t.era][0]);
      expect(t.cost, t.id).toBeLessThanOrEqual(band[t.era][1]);
    }
    const final = TECHS[FINAL_TECH];
    expect(final.cost).toBe(Math.max(...TECH_LIST.map((t) => t.cost)));
  });

  it('unlocks every non-starting component, hull and building exactly once', () => {
    const count = (pick: (t: (typeof TECH_LIST)[number]) => string[] | undefined) => {
      const n: Record<string, number> = {};
      for (const t of TECH_LIST) for (const id of pick(t) ?? []) n[id] = (n[id] ?? 0) + 1;
      return n;
    };
    const comps = count((t) => t.unlocks.components);
    for (const c of COMPONENT_LIST) expect(comps[c.id] ?? 0, `component ${c.id}`).toBe(c.starting ? 0 : 1);
    for (const id of Object.keys(comps)) expect(COMPONENTS[id], `unknown component ${id}`).toBeDefined();

    const hulls = count((t) => t.unlocks.hulls);
    for (const h of DESIGNABLE_HULLS) expect(hulls[h] ?? 0, `hull ${h}`).toBe(HULLS[h].starting ? 0 : 1);
    for (const id of Object.keys(hulls)) expect(DESIGNABLE_HULLS as string[], `hull ${id}`).toContain(id);

    const blds = count((t) => t.unlocks.buildings);
    for (const b of BUILDING_LIST) expect(blds[b.id] ?? 0, `building ${b.id}`).toBe(b.starting ? 0 : 1);
    for (const id of Object.keys(blds)) expect(BUILDING_LIST.some((b) => b.id === id), `unknown building ${id}`).toBe(true);

    const projects = count((t) => t.unlocks.projects);
    for (const p of Object.keys(PROJECTS)) expect(projects[p], `project ${p}`).toBe(1);
  });

  it("puts each component's tech in the component's own era", () => {
    for (const t of TECH_LIST) for (const c of t.unlocks.components ?? []) expect(COMPONENTS[c].era, `${c} in ${t.id}`).toBe(t.era);
  });

  it('places hulls and buildings in the intended eras', () => {
    const techOf = (kind: 'hulls' | 'buildings', id: string) => TECH_LIST.find((t) => (t.unlocks[kind] as string[] | undefined)?.includes(id))!;
    expect(['chemical', 'fusion']).toContain(techOf('hulls', 'destroyer').era);
    expect(techOf('hulls', 'cruiser').era).toBe('fusion');
    expect(techOf('hulls', 'carrier').era).toBe('fusion');
    expect(['antimatter', 'exotic']).toContain(techOf('hulls', 'dreadnought').era);
    // the carrier comes with (or after) its first fighter wing
    const carrier = techOf('hulls', 'carrier');
    const fighter = TECH_LIST.find((t) => t.unlocks.components?.includes('fighter_1'))!;
    expect(carrier.id === fighter.id || ancestors(carrier.id).has(fighter.id)).toBe(true);
    for (const b of ['trade_hub', 'defence_platform', 'sensor_array']) expect(techOf('buildings', b).era).toBe('chemical');
    expect(techOf('buildings', 'orbital_foundry').era).toBe('fusion');
    expect(techOf('buildings', 'research_institute').era).toBe('antimatter');
    expect(techOf('buildings', 'stock_exchange').era).toBe('antimatter');
  });

  it('ends with dyson_theory', () => {
    const t = TECHS.dyson_theory;
    expect(FINAL_TECH).toBe('dyson_theory');
    expect(t.era).toBe('exotic');
    expect(t.branch).toBe('special');
    expect(t.unlocks.projects).toEqual(['dyson_sphere']);
    const exoticPrereqs = t.prereqs.filter((p) => TECHS[p].era === 'exotic');
    expect(exoticPrereqs.length).toBeGreaterThanOrEqual(3);
    expect(new Set(exoticPrereqs.map((p) => TECHS[p].branch)).size).toBeGreaterThanOrEqual(3);
    expect(TECH_LIST.every((x) => !x.prereqs.includes('dyson_theory'))).toBe(true);
  });

  it('keeps total bonuses sane', () => {
    const state = makeState();
    for (const t of TECH_LIST) grantTech(state, 0, t.id);
    const b = playerBonuses(state, 0);
    for (const v of [b.creditsPct, b.productionPct, b.researchPct]) {
      expect(v).toBeGreaterThanOrEqual(60);
      expect(v).toBeLessThanOrEqual(80);
    }
    expect(b.sensorRange).toBe(2);
    expect(b.buildingSlots).toBe(2);
    expect(b.repairRate).toBeGreaterThan(0);
    expect(b.repairRate).toBeLessThanOrEqual(0.15);
  });
});

describe('tech layout', () => {
  const layout = techLayout();
  it('gives every tech its own cell', () => {
    const seen = new Set<string>();
    for (const t of TECH_LIST) {
      const c = layout[t.id];
      expect(c, t.id).toBeDefined();
      expect(Number.isInteger(c.col) && Number.isInteger(c.row) && c.col >= 0 && c.row >= 0).toBe(true);
      const k = `${c.col},${c.row}`;
      expect(seen.has(k), `collision at ${k} (${t.id})`).toBe(false);
      seen.add(k);
    }
  });
  it('puts prerequisites to the left and eras in order', () => {
    const cols = eraColumns();
    for (const t of TECH_LIST) {
      for (const p of t.prereqs) expect(layout[p].col, `${p} → ${t.id}`).toBeLessThan(layout[t.id].col);
      const span = cols[t.era];
      expect(layout[t.id].col).toBeGreaterThanOrEqual(span.start);
      expect(layout[t.id].col).toBeLessThan(span.start + span.count);
    }
    expect(cols.chemical.start).toBe(0);
    expect(cols.fusion.start).toBe(cols.chemical.start + cols.chemical.count);
  });
  it('groups rows by branch', () => {
    const rows = branchRows();
    for (const t of TECH_LIST) {
      const span = rows[t.branch];
      expect(layout[t.id].row).toBeGreaterThanOrEqual(span.start);
      expect(layout[t.id].row).toBeLessThan(span.start + span.count);
    }
    expect(rows.weapons.start).toBe(0);
    expect(rows.special.start).toBeGreaterThan(rows.economy.start);
  });
});

describe('research logic', () => {
  it('knows what can be researched', () => {
    const state = makeState();
    const p = state.players[0];
    expect(getTech('rocketry')?.name).toBeTruthy();
    expect(getTech('nope')).toBeUndefined();
    expect(canResearch(p, 'rocketry')).toBe(true);
    expect(canResearch(p, 'warship_doctrine')).toBe(false);
    expect(availableTechs(p).every((t) => t.prereqs.length === 0)).toBe(true);
    grantTech(state, 0, 'rocketry');
    expect(canResearch(p, 'rocketry')).toBe(false);
    expect(canResearch(p, 'warship_doctrine')).toBe(true);
    expect(researchChain(p, 'fusion_beams')).toEqual(['warship_doctrine', 'fusion_beams']);
    expect(chainCost(p, 'fusion_beams')).toBe(TECHS.warship_doctrine.cost + TECHS.fusion_beams.cost);
  });

  it('progresses, completes, unlocks and announces', () => {
    const state = makeState();
    const p = state.players[0];
    expect(setResearch(state, 0, 'rocketry')).toBe(true);
    expect(setResearch(state, 0, 'nope')).toBe(false);
    processResearch(state, 0, 10);
    expect(p.research.progress).toBe(10);
    expect(researchProgress(state, 0, 5)).toEqual({ current: 'rocketry', progress: 10, cost: 35, turnsLeft: 5 });
    expect(turnsToResearch(p, 'rocketry', 0)).toBe(Infinity);
    expect(turnsToResearch(p, 'deflector_fields', 10)).toBe(4);
    processResearch(state, 0, 25);
    expect(p.research.researched).toEqual(['rocketry']);
    expect(p.research.current).toBeNull();
    expect(p.research.progress).toBe(0);
    expect(p.unlockedComponents).toContain('missile_1');
    const evs = eventsFor(state, 0, 'research_done');
    expect(evs).toHaveLength(1);
    expect(evs[0].text).toContain('Guided Rocketry');
    expect(evs[0].text).toContain(COMPONENTS.missile_1.name);
    expect(setResearch(state, 0, 'rocketry')).toBe(false);
  });

  it('carries overflow through the queue, completing several techs in one go', () => {
    const state = makeState();
    const p = state.players[0];
    setResearch(state, 0, 'rocketry');           // 35
    queueResearch(state, 0, 'ion_propulsion');   // 40
    queueResearch(state, 0, 'deflector_fields'); // 40
    expect(p.research.queue).toEqual(['ion_propulsion', 'deflector_fields']);
    processResearch(state, 0, 35 + 40 + 7);
    expect(p.research.researched).toEqual(['rocketry', 'ion_propulsion']);
    expect(p.research.current).toBe('deflector_fields');
    expect(p.research.progress).toBe(7);
    expect(p.research.queue).toEqual([]);
    expect(p.unlockedComponents).toContain('engine_1');
    // overflow with nothing queued is lost
    processResearch(state, 0, 500);
    expect(p.research.current).toBeNull();
    expect(p.research.progress).toBe(0);
  });

  it('queues missing prerequisites automatically, in a valid order', () => {
    const state = makeState();
    const p = state.players[0];
    expect(setResearch(state, 0, 'carrier_operations')).toBe(true);
    const plan = [p.research.current!, ...p.research.queue];
    expect(plan[plan.length - 1]).toBe('carrier_operations');
    expect(new Set(plan).size).toBe(plan.length);
    const done = new Set<string>();
    for (const id of plan) {
      for (const pre of TECHS[id].prereqs) expect(done.has(pre), `${pre} before ${id}`).toBe(true);
      done.add(id);
    }
    expect(canResearch(p, p.research.current!)).toBe(true);
    // research the whole plan
    processResearch(state, 0, plan.reduce((a, id) => a + TECHS[id].cost, 0));
    expect(p.unlockedHulls).toEqual(expect.arrayContaining(['destroyer', 'cruiser', 'carrier']));
    expect(p.unlockedComponents).toContain('fighter_1');
    expect(p.research.current).toBeNull();
  });

  it('keeps per-tech progress when switching', () => {
    const state = makeState();
    const p = state.players[0];
    setResearch(state, 0, 'rocketry');
    processResearch(state, 0, 20);
    setResearch(state, 0, 'ion_propulsion');
    expect(p.research.current).toBe('ion_propulsion');
    expect(p.research.progress).toBe(0);
    expect(techProgress(state, 0, 'rocketry')).toBe(20);
    processResearch(state, 0, 5);
    setResearch(state, 0, 'rocketry');
    expect(p.research.progress).toBe(20);
    expect(techProgress(state, 0, 'ion_propulsion')).toBe(5);
    expect(JSON.parse(JSON.stringify(state))).toEqual(state); // ext stays plain JSON
  });

  it('setResearch keeps the rest of the queue; unqueue removes dependants; clear empties', () => {
    const state = makeState();
    const p = state.players[0];
    setResearch(state, 0, 'rocketry');
    queueResearch(state, 0, 'fusion_beams'); // adds warship_doctrine first
    expect(p.research.queue).toEqual(['warship_doctrine', 'fusion_beams']);
    expect(queueResearch(state, 0, 'fusion_beams')).toBe(true); // no duplicates
    expect(p.research.queue).toEqual(['warship_doctrine', 'fusion_beams']);
    setResearch(state, 0, 'ion_propulsion');
    expect(p.research.current).toBe('ion_propulsion');
    // rocketry was dropped as current but is still needed by the queued techs, so it is re-inserted
    expect(p.research.queue).toEqual(['rocketry', 'warship_doctrine', 'fusion_beams']);
    expect(unqueueResearch(state, 0, 'warship_doctrine')).toBe(true);
    expect(p.research.queue).toEqual(['rocketry']);
    expect(unqueueResearch(state, 0, 'warship_doctrine')).toBe(false);
    expect(unqueueResearch(state, 0, 'ion_propulsion')).toBe(true);
    expect(p.research.current).toBe('rocketry');
    clearResearch(state, 0);
    expect(p.research.current).toBeNull();
    expect(p.research.queue).toEqual([]);
  });

  it('loses points with nothing selected and reminds the human once', () => {
    const state = makeState();
    processResearch(state, 0, 10);
    processResearch(state, 0, 10);
    expect(eventsFor(state, 0, 'info')).toHaveLength(1);
    expect(state.players[0].research.progress).toBe(0);
    processResearch(state, 1, 10);
    expect(eventsFor(state, 1, 'info')).toHaveLength(0);
    setResearch(state, 0, 'rocketry');
    processResearch(state, 0, 40);
    processResearch(state, 0, 10);
    expect(eventsFor(state, 0, 'info')).toHaveLength(2);
  });

  it('grantTech applies unlocks without duplicates and sums bonuses', () => {
    const state = makeState();
    const p = state.players[0];
    expect(playerBonuses(state, 0)).toEqual({ creditsPct: 0, productionPct: 0, researchPct: 0, sensorRange: 0, repairRate: 0, buildingSlots: 0 });
    grantTech(state, 0, 'industrial_automation');
    grantTech(state, 0, 'fusion_power');
    grantTech(state, 0, 'fusion_power');
    grantTech(state, 0, 'orbital_construction');
    grantTech(state, 0, 'deep_space_arrays');
    grantTech(state, 0, 'dyson_theory');
    expect(p.research.researched.filter((x) => x === 'fusion_power')).toHaveLength(1);
    const b = playerBonuses(state, 0);
    expect(b.productionPct).toBe(20);
    expect(b.buildingSlots).toBe(1);
    expect(b.sensorRange).toBe(1);
    expect(p.unlockedBuildings.filter((x) => x === 'orbital_foundry')).toHaveLength(1);
    expect(p.unlockedProjects).toEqual(['dyson_sphere']);
    expect(eventsFor(state, 0)).toHaveLength(0);
    // granting the current tech moves on to the queue
    setResearch(state, 0, 'rocketry');
    queueResearch(state, 0, 'ion_propulsion');
    grantTech(state, 0, 'rocketry');
    expect(p.research.current).toBe('ion_propulsion');
  });

  it('a focused science path is long but reachable', () => {
    const state = makeState();
    const total = chainCost(state.players[0], 'dyson_theory');
    expect(total).toBeGreaterThan(6000);
    expect(total).toBeLessThan(11000);
  });
});
