import { describe, expect, it } from 'vitest';
import { PROJECTS } from '../src/core/data/buildings';
import { DOMINANCE_FRACTION } from '../src/core/data/rules';
import { aiPropose, pendingProposals } from '../src/core/diplomacy';
import { grantTech } from '../src/core/research';
import { checkElimination, checkVictory, dominanceTarget, hasBuiltProject, recordProjectBuilt, victoryProgress } from '../src/core/victory';
import { addFleet, addSystem, eventsFor, makeState } from './helpers-c';

/** 3 players, 10 systems: 2 each + 4 unowned. */
function world() {
  const s = makeState(['warlord', 'turtle']);
  const sys = [];
  for (let i = 0; i < 10; i++) sys.push(addSystem(s, { q: i - 5, r: 0 }, i < 6 ? i % 3 : null));
  return { s, sys };
}

describe('elimination', () => {
  it('leaves players with colonies alone', () => {
    const { s } = world();
    checkElimination(s);
    expect(s.players.every((p) => p.alive)).toBe(true);
    expect(s.events).toHaveLength(0);
    expect(checkVictory(s)).toBeNull();
    expect(s.phase).toBe('player');
  });

  it('removes a player with no systems, their ships, battles and offers', () => {
    const { s, sys } = world();
    const mine = addFleet(s, 0, { q: 0, r: 1 }, 2);
    addFleet(s, 1, { q: 1, r: 1 }, 3);
    addFleet(s, 1, { q: 2, r: 1 }, 1, false);
    const raiders = addFleet(s, 2, { q: -1, r: 1 }, 1);
    s.pendingBattles.push({ id: 'b1', attacker: 1, defender: 0, attackerFleetIds: [], fromHex: { q: 1, r: 1 }, hex: { q: 0, r: 1 } });
    s.pendingBattles.push({ id: 'b2', attacker: 2, defender: 0, attackerFleetIds: [raiders.id], fromHex: { q: -1, r: 1 }, hex: { q: 0, r: 1 } });
    aiPropose(s, 1, 0, 'pact');
    expect(pendingProposals(s, 0)).toHaveLength(1);
    for (const x of sys) if (x.owner === 1) { x.owner = 2; }
    checkElimination(s);
    expect(s.players[1].alive).toBe(false);
    expect(Object.values(s.ships).some((x) => x.owner === 1)).toBe(false);
    expect(Object.values(s.fleets).some((x) => x.owner === 1)).toBe(false);
    expect(s.fleets[mine.id].shipIds).toHaveLength(2);
    expect(Object.keys(s.ships)).toHaveLength(3);
    expect(s.pendingBattles.map((b) => b.id)).toEqual(['b2']);
    expect(pendingProposals(s, 0)).toHaveLength(0);
    for (const p of s.players) expect(eventsFor(s, p.id, 'eliminated')).toHaveLength(1);
    expect(eventsFor(s, 0, 'eliminated')[0].text).toContain(s.players[1].name);
    // idempotent
    checkElimination(s);
    expect(eventsFor(s, 0, 'eliminated')).toHaveLength(1);
    // two rivals still alive → no winner yet
    expect(checkVictory(s)).toBeNull();
  });
});

describe('victory conditions', () => {
  it('conquest: the last player standing wins', () => {
    const { s, sys } = world();
    for (const x of sys) if (x.owner !== null) x.owner = 0;
    // 6 of 10 would also be dominance — conquest is checked first
    checkElimination(s);
    const w = checkVictory(s);
    expect(w).toEqual({ player: 0, type: 'conquest' });
    expect(s.winner).toEqual(w);
    expect(s.phase).toBe('gameover');
    for (const p of s.players) expect(eventsFor(s, p.id, 'victory')).toHaveLength(1);
    // already decided: nothing changes, no new events
    expect(checkVictory(s)).toEqual(w);
    expect(eventsFor(s, 0, 'victory')).toHaveLength(1);
  });

  it('science: completing the Dyson Sphere wins', () => {
    const { s } = world();
    expect(hasBuiltProject(s, 2, 'dyson_sphere')).toBe(false);
    recordProjectBuilt(s, 2, 'dyson_sphere');
    recordProjectBuilt(s, 2, 'dyson_sphere');
    expect((s.ext.victory as { projects: Record<number, string[]> }).projects[2]).toEqual(['dyson_sphere']);
    expect(checkVictory(s)).toEqual({ player: 2, type: 'science' });
    expect(s.phase).toBe('gameover');
    expect(eventsFor(s, 0, 'victory')[0].text).toContain(s.players[2].name);
  });

  it('dominance: owning 60% of all systems wins', () => {
    const { s, sys } = world();
    expect(dominanceTarget(s)).toBe(Math.ceil(DOMINANCE_FRACTION * 10));
    const free = sys.filter((x) => x.owner === null);
    for (const x of free.slice(0, 3)) x.owner = 1; // 5 of 10
    expect(checkVictory(s)).toBeNull();
    free[3].owner = 1; // 6 of 10
    expect(checkVictory(s)).toEqual({ player: 1, type: 'dominance' });
    // rounding up: 7 systems need ceil(4.2) = 5
    const t = makeState(['turtle']);
    for (let i = 0; i < 7; i++) addSystem(t, { q: i, r: 0 }, i < 4 ? 0 : i === 4 ? 1 : null);
    expect(dominanceTarget(t)).toBe(5);
    expect(checkVictory(t)).toBeNull();
  });

  it('human defeat: the strongest surviving AI is declared the winner', () => {
    const { s, sys } = world();
    addFleet(s, 2, { q: 3, r: 3 }, 5);
    addFleet(s, 1, { q: -3, r: 3 }, 1);
    addFleet(s, 0, { q: 0, r: 3 }, 1);
    for (const x of sys) if (x.owner === 0) x.owner = null;
    checkElimination(s);
    expect(s.players[0].alive).toBe(false);
    expect(checkVictory(s)).toEqual({ player: 2, type: 'conquest' });
    expect(s.phase).toBe('gameover');
    expect(eventsFor(s, 0, 'victory')).toHaveLength(1);
  });
});

describe('victoryProgress', () => {
  it('reports all three tracks', () => {
    const { s, sys } = world();
    let v = victoryProgress(s, 0);
    expect(v.conquest).toEqual({ rivalsAlive: 2, rivalsTotal: 2 });
    expect(v.dominance).toEqual({ owned: 2, total: 10, needed: 6 });
    expect(v.science).toEqual({ hasTech: false, projectProgress: 0, projectCost: PROJECTS.dyson_sphere.cost, built: false });

    grantTech(s, 0, 'dyson_theory');
    const home = sys.find((x) => x.owner === 0)!;
    home.colony!.queue.push({ id: 'q1', kind: 'building', ref: 'mine', progress: 30, cost: 50 });
    home.colony!.queue.push({ id: 'q2', kind: 'project', ref: 'dyson_sphere', progress: 700, cost: PROJECTS.dyson_sphere.cost });
    const rival = sys.find((x) => x.owner === 1)!;
    rival.colony!.queue.push({ id: 'q3', kind: 'project', ref: 'dyson_sphere', progress: 2000, cost: PROJECTS.dyson_sphere.cost });
    s.players[2].alive = false;
    v = victoryProgress(s, 0);
    expect(v.conquest).toEqual({ rivalsAlive: 1, rivalsTotal: 2 });
    expect(v.science.hasTech).toBe(true);
    expect(v.science.projectProgress).toBe(700);
    expect(v.science.built).toBe(false);

    recordProjectBuilt(s, 0, 'dyson_sphere');
    v = victoryProgress(s, 0);
    expect(v.science.built).toBe(true);
    expect(v.science.projectProgress).toBe(v.science.projectCost);
  });
});
