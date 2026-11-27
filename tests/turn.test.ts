import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => [] as string[]);

vi.mock('../src/core/ai', () => ({ runAiTurn: vi.fn((_s, pid) => { calls.push(`ai:${pid}`); }) }));
vi.mock('../src/core/economy', async (orig) => ({
  ...(await orig<typeof import('../src/core/economy')>()),
  processEconomy: vi.fn((_s, pid) => { calls.push(`economy:${pid}`); }),
}));
vi.mock('../src/core/movement', async (orig) => ({
  ...(await orig<typeof import('../src/core/movement')>()),
  continueFleetPaths: vi.fn((_s, pid) => { calls.push(`paths:${pid}`); }),
  resetMoves: vi.fn((s) => { calls.push(`resetMoves@${s.turn}`); }),
  applyBlackHoles: vi.fn(() => { calls.push('blackholes'); }),
}));
vi.mock('../src/core/diplomacy', async (orig) => ({
  ...(await orig<typeof import('../src/core/diplomacy')>()),
  tickDiplomacy: vi.fn(() => { calls.push('diplomacy'); }),
}));
vi.mock('../src/core/victory', async (orig) => ({
  ...(await orig<typeof import('../src/core/victory')>()),
  checkElimination: vi.fn(() => { calls.push('elimination'); }),
  checkVictory: vi.fn(() => { calls.push('victory'); return null; }),
}));
vi.mock('../src/core/visibility', async (orig) => ({
  ...(await orig<typeof import('../src/core/visibility')>()),
  recomputeVisibility: vi.fn(() => { calls.push('visibility'); }),
}));

import { runAiTurn } from '../src/core/ai';
import { processEconomy } from '../src/core/economy';
import { continueFleetPaths } from '../src/core/movement';
import { canEndTurn, endTurn, finishTurn, prunePendingBattles } from '../src/core/turn';
import { checkVictory } from '../src/core/victory';
import type { Fleet, GameState, PendingBattle } from '../src/core/types';
import { addFleet, addSystem, makeTestState, setStatus, setWar } from './helpers';

let state: GameState;
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(runAiTurn).mockImplementation((_s, pid) => { calls.push(`ai:${pid}`); });
  vi.mocked(checkVictory).mockImplementation(() => { calls.push('victory'); return null; });
  calls.length = 0;
  state = makeTestState({ players: 3 });
});

/** Player `attacker`'s frigate next to a defender fleet, at war, with a queued battle. */
function queueBattle(attacker = 1, defender = 0): { battle: PendingBattle; atk: Fleet; def: Fleet } {
  setWar(state, attacker, defender);
  const atk = addFleet(state, attacker, { q: 0, r: 0 }, [`p${attacker}-frigate`]);
  const def = addFleet(state, defender, { q: 1, r: 0 }, [`p${defender}-frigate`]);
  const battle: PendingBattle = {
    id: `b${state.pendingBattles.length + 1}`, attacker, defender, attackerFleetIds: [atk.id], fromHex: { q: 0, r: 0 }, hex: { q: 1, r: 0 },
  };
  state.pendingBattles.push(battle);
  return { battle, atk, def };
}

describe('endTurn', () => {
  it('runs the whole round in order when no battles come up', () => {
    endTurn(state);
    expect(calls).toEqual([
      'paths:0', 'ai:1', 'ai:2',
      'economy:0', 'economy:1', 'economy:2',
      'blackholes', 'diplomacy', 'elimination', 'victory',
      'resetMoves@2', 'visibility',
    ]);
    expect(state.turn).toBe(2);
    expect(state.phase).toBe('player');
  });
  it('skips dead AI players', () => {
    state.players[1].alive = false;
    endTurn(state);
    expect(calls).not.toContain('ai:1');
    expect(calls).not.toContain('economy:1');
    expect(calls).toContain('ai:2');
    expect(calls).toContain('economy:2');
  });
  it('does not move a dead human but still runs the AIs', () => {
    state.players[0].alive = false;
    endTurn(state);
    expect(continueFleetPaths).not.toHaveBeenCalled();
    expect(calls.slice(0, 2)).toEqual(['ai:1', 'ai:2']);
    expect(calls).not.toContain('economy:0');
  });
  it('stops in the battles phase when an AI attacks the human', () => {
    vi.mocked(runAiTurn).mockImplementation((_s, pid) => {
      calls.push(`ai:${pid}`);
      if (pid === 1) queueBattle(1, 0);
    });
    endTurn(state);
    expect(state.phase).toBe('battles');
    expect(state.turn).toBe(1);
    expect(calls).toEqual(['paths:0', 'ai:1', 'ai:2']);
    expect(processEconomy).not.toHaveBeenCalled();
    expect(canEndTurn(state)).toEqual({ ok: false, reason: 'Resolve pending battles first' });

    endTurn(state); // pressing End Turn again must not replay the AI
    expect(calls).toEqual(['paths:0', 'ai:1', 'ai:2']);

    state.pendingBattles = []; // the UI fought it
    finishTurn(state);
    expect(state.phase).toBe('player');
    expect(state.turn).toBe(2);
  });
  it('drops a battle whose defenders were destroyed later in the AI phase', () => {
    vi.mocked(runAiTurn).mockImplementation((s, pid) => {
      if (pid === 1) queueBattle(1, 0);
      if (pid === 2) {
        const def = Object.values(s.fleets).find((f) => f.owner === 0)!;
        for (const id of def.shipIds) delete s.ships[id];
        delete s.fleets[def.id];
      }
    });
    endTurn(state);
    expect(state.pendingBattles).toEqual([]);
    expect(state.phase).toBe('player');
    expect(state.turn).toBe(2);
  });
  it('refuses to start while a battle from the human turn is unresolved', () => {
    queueBattle(0, 1);
    expect(canEndTurn(state).ok).toBe(false);
    endTurn(state);
    expect(calls).toEqual([]);
    expect(state.phase).toBe('player');
    expect(state.turn).toBe(1);
  });
  it('survives an AI that throws', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(runAiTurn).mockImplementation((_s, pid) => {
      if (pid === 1) throw new Error('boom');
      calls.push(`ai:${pid}`);
    });
    expect(() => endTurn(state)).not.toThrow();
    expect(calls).toContain('ai:2');
    expect(state.turn).toBe(2);
    expect(err).toHaveBeenCalled();
    const info = state.events.filter((e) => e.type === 'info' && e.player === 0);
    expect(info).toHaveLength(1);
    expect(info[0].text).toContain(state.players[1].name);
    err.mockRestore();
  });
  it('is a no-op once the game is over', () => {
    state.phase = 'gameover';
    endTurn(state);
    finishTurn(state);
    expect(calls).toEqual([]);
    expect(state.turn).toBe(1);
    expect(canEndTurn(state)).toEqual({ ok: false, reason: 'The game is over' });
  });
});

describe('finishTurn', () => {
  it('throws while battles are pending', () => {
    queueBattle(1, 0);
    state.phase = 'battles';
    expect(() => finishTurn(state)).toThrow(/pending/);
    expect(processEconomy).not.toHaveBeenCalled();
    expect(state.turn).toBe(1);
    expect(state.phase).toBe('battles');
  });
  it('prunes dead battles instead of throwing', () => {
    const { atk } = queueBattle(1, 0);
    for (const id of atk.shipIds) delete state.ships[id];
    delete state.fleets[atk.id];
    state.phase = 'battles';
    expect(() => finishTurn(state)).not.toThrow();
    expect(state.phase).toBe('player');
    expect(state.turn).toBe(2);
  });
  it('ends the game without advancing the turn when someone has won', () => {
    vi.mocked(checkVictory).mockImplementation((s) => {
      s.winner = { player: 1, type: 'conquest' };
      s.phase = 'gameover';
      return s.winner;
    });
    finishTurn(state);
    expect(state.phase).toBe('gameover');
    expect(state.turn).toBe(1);
    expect(calls).not.toContain('resetMoves@2');
    expect(calls[calls.length - 1]).toBe('visibility');
  });
  it('treats a returned winner as game over even if phase was not set', () => {
    vi.mocked(checkVictory).mockImplementation(() => ({ player: 0, type: 'science' }));
    finishTurn(state);
    expect(state.phase).toBe('gameover');
  });
});

describe('canEndTurn', () => {
  it('is ok in a quiet player phase', () => {
    expect(canEndTurn(state)).toEqual({ ok: true });
  });
});

describe('prunePendingBattles', () => {
  it('keeps a valid battle', () => {
    queueBattle(1, 0);
    expect(prunePendingBattles(state)).toBe(0);
    expect(state.pendingBattles).toHaveLength(1);
  });
  it('drops battles whose attacking fleets are gone and trims partial losses', () => {
    const { battle, atk } = queueBattle(1, 0);
    const second = addFleet(state, 1, { q: 0, r: 0 }, ['p1-scout']);
    battle.attackerFleetIds.push(second.id, 'ghost');
    for (const id of atk.shipIds) delete state.ships[id];
    delete state.fleets[atk.id];
    expect(prunePendingBattles(state)).toBe(0);
    expect(battle.attackerFleetIds).toEqual([second.id]);
    second.shipIds = [];
    expect(prunePendingBattles(state)).toBe(1);
    expect(state.pendingBattles).toEqual([]);
  });
  it('drops battles whose defender left the hex, unless platforms remain', () => {
    const { def } = queueBattle(1, 0);
    def.hex = { q: 2, r: 0 };
    const sys = addSystem(state, { q: 1, r: 0 }, { owner: 0, buildings: ['defence_platform'] });
    expect(prunePendingBattles(state)).toBe(0);
    sys.colony!.buildings = ['mine'];
    expect(prunePendingBattles(state)).toBe(1);
  });
  it('ignores other players fleets on the contested hex', () => {
    const { def } = queueBattle(1, 0);
    def.owner = 2;
    expect(prunePendingBattles(state)).toBe(1);
  });
  it('drops battles when a side is dead or peace was made', () => {
    queueBattle(1, 0);
    setStatus(state, 0, 1, 'peace');
    expect(prunePendingBattles(state)).toBe(1);
    queueBattle(2, 0);
    state.players[2].alive = false;
    expect(prunePendingBattles(state)).toBe(1);
  });
});
