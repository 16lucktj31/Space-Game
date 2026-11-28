import { describe, expect, it } from 'vitest';
import {
  buildContext, chooseLoadout, emptyProfile, getMemory, runAiTurn, warDesire, weaponEffectiveness, type EnemyProfile,
} from '../src/core/ai';
import { resolvePendingAuto } from '../src/core/combat';
import { COMPONENTS } from '../src/core/data/components';
import { validateDesign } from '../src/core/designs';
import { atWar, hasContact } from '../src/core/diplomacy';
import { key } from '../src/core/hex';
import { createGame } from '../src/core/setup';
import { finishTurn } from '../src/core/turn';
import type { GameState, Player, WeaponType } from '../src/core/types';
import { playRound, validateState } from '../sim/playtest';
import { makePlayer, makeTestState } from './helpers';

const profile = (over: Partial<EnemyProfile>): EnemyProfile => ({ ...emptyProfile(), samples: 6, hull: 150, shields: 20, armour: 20, avgSize: 3, ...over });
const share = (laser: number, railgun: number, missile: number, fighter: number): Record<WeaponType, number> => ({ laser, railgun, missile, fighter });

function playerWith(components: string[], hulls: string[] = []): Player {
  const p = makePlayer(1);
  for (const c of components) if (!p.unlockedComponents.includes(c)) p.unlockedComponents.push(c);
  for (const h of hulls) if (!p.unlockedHulls.includes(h as never)) p.unlockedHulls.push(h as never);
  return p;
}
const typesOf = (ids: string[]): WeaponType[] => ids.map((id) => COMPONENTS[id].weapon!.type);
const count = <T,>(list: T[], v: T): number => list.filter((x) => x === v).length;

function newGame(seed: string, size: 'small' | 'medium' = 'small', aiCount = 3, difficulty: 'easy' | 'normal' | 'hard' = 'normal'): GameState {
  return createGame({ seed, galaxySize: size, aiCount, difficulty, playerName: 'Terran Alliance', playerColor: '#4db8ff', tutorial: false });
}
const aiErrors = (state: GameState): string[] =>
  state.players.filter((p) => p.ai && getMemory(p).errors > 0).map((p) => `${p.name}: ${getMemory(p).lastError}`);

describe('chooseLoadout — counters', () => {
  const full = playerWith(['missile_1', 'pd_1', 'flak_1', 'shield_1', 'engine_1', 'fighter_1'], ['destroyer', 'cruiser', 'carrier']);

  it('fits point defence when the enemy has been seen using missiles', () => {
    const intel = profile({ weaponShare: share(0.2, 0.1, 0.7, 0) });
    for (const hull of ['frigate', 'destroyer', 'cruiser'] as const) {
      const l = chooseLoadout(full, hull, intel, 'line');
      expect(l.utilities.some((u) => COMPONENTS[u].effects?.pointDefence), hull).toBe(true);
    }
    // …and not when they have no missiles
    const none = chooseLoadout(full, 'frigate', profile({ weaponShare: share(0.5, 0.5, 0, 0) }), 'line');
    expect(none.utilities.some((u) => COMPONENTS[u].effects?.pointDefence)).toBe(false);
  });

  it('fits flak when the enemy has been seen using fighters', () => {
    const l = chooseLoadout(full, 'destroyer', profile({ weaponShare: share(0.2, 0.2, 0, 0.6), bigShare: 0.5 }), 'line');
    expect(l.utilities.some((u) => COMPONENTS[u].effects?.flak)).toBe(true);
  });

  it('picks lasers against shield-heavy ships and railguns against armour-heavy ships', () => {
    const shields = profile({ shields: 220, armour: 10, hull: 120, pointDefence: 2, weaponShare: share(0.5, 0.5, 0, 0) });
    const vsShields = typesOf(chooseLoadout(full, 'cruiser', shields, 'line').weapons);
    expect(count(vsShields, 'laser')).toBeGreaterThan(vsShields.length / 2);
    expect(count(vsShields, 'railgun')).toBe(0);

    const armour = profile({ shields: 10, armour: 220, hull: 120, pointDefence: 2, weaponShare: share(0.5, 0.5, 0, 0) });
    const vsArmour = typesOf(chooseLoadout(full, 'cruiser', armour, 'line').weapons);
    expect(count(vsArmour, 'railgun')).toBeGreaterThan(vsArmour.length / 2);
    expect(count(vsArmour, 'laser')).toBe(0);
    expect(weaponEffectiveness('laser', shields)).toBeGreaterThan(weaponEffectiveness('railgun', shields));
    expect(weaponEffectiveness('railgun', armour)).toBeGreaterThan(weaponEffectiveness('laser', armour));
  });

  it('picks missiles when the enemy has no point defence, and drops them when it has plenty', () => {
    const open = profile({ pointDefence: 0, weaponShare: share(0.5, 0.5, 0, 0) });
    const a = typesOf(chooseLoadout(full, 'destroyer', open, 'line').weapons);
    expect(count(a, 'missile')).toBeGreaterThanOrEqual(2);
    const guarded = profile({ pointDefence: 3, weaponShare: share(0.5, 0.5, 0, 0) });
    const b = typesOf(chooseLoadout(full, 'destroyer', guarded, 'line').weapons);
    expect(count(b, 'missile')).toBe(0);
  });

  it('puts fighters on a carrier against big hulls without flak', () => {
    const big = profile({ bigShare: 0.8, smallShare: 0, flak: 0, avgSize: 4.5, pointDefence: 1, weaponShare: share(0.5, 0.5, 0, 0) });
    const l = typesOf(chooseLoadout(full, 'carrier', big, 'carrier').weapons);
    expect(count(l, 'fighter')).toBeGreaterThan(l.length / 2);
    // fighters never go on anything but a carrier
    expect(count(typesOf(chooseLoadout(full, 'cruiser', big, 'line').weapons), 'fighter')).toBe(0);
    // heavy flak makes the carrier fall back on other weapons
    const flakky = profile({ bigShare: 0.8, flak: 3, weaponShare: share(0.5, 0.5, 0, 0) });
    expect(weaponEffectiveness('fighter', flakky)).toBeLessThan(0.3);
  });

  it('answers lasers with armour and railguns with shields', () => {
    const lasers = chooseLoadout(full, 'frigate', profile({ weaponShare: share(0.9, 0.1, 0, 0) }), 'line');
    expect(COMPONENTS[lasers.utilities[0]].effects?.armour).toBeTruthy();
    const rails = chooseLoadout(full, 'frigate', profile({ weaponShare: share(0.1, 0.9, 0, 0) }), 'line');
    expect(COMPONENTS[rails.utilities[0]].effects?.shields).toBeTruthy();
  });

  it('builds a balanced mix with no intel, and always a legal design', () => {
    const l = chooseLoadout(full, 'cruiser', null, 'line');
    expect(new Set(typesOf(l.weapons)).size).toBeGreaterThanOrEqual(2);
    expect(l.utilities.some((u) => COMPONENTS[u].effects?.armour)).toBe(true);
    expect(l.utilities.some((u) => COMPONENTS[u].effects?.shields)).toBe(true);
    const intels = [null, profile({ weaponShare: share(0, 0, 1, 0) }), profile({ weaponShare: share(0, 0, 0, 1), bigShare: 1 })];
    for (const hull of ['scout', 'frigate', 'destroyer', 'cruiser', 'carrier'] as const) {
      for (const role of ['line', 'escort', 'strike', 'carrier'] as const) {
        for (const intel of intels) {
          const fit = chooseLoadout(full, hull, intel, role);
          const p = playerWith(['missile_1', 'pd_1', 'flak_1', 'shield_1', 'engine_1', 'fighter_1'], ['destroyer', 'cruiser', 'carrier']);
          expect(validateDesign(p, { name: 'Test Fit', hullId: hull, ...fit }), `${hull}/${role}`).toEqual([]);
        }
      }
    }
    // a starting player (lasers, railguns, armour only) still gets a full, legal frigate
    const basic = chooseLoadout(makePlayer(1), 'frigate', null, 'line');
    expect(basic.weapons).toHaveLength(2);
    expect(basic.utilities).toHaveLength(1);
  });
});

describe('runAiTurn', () => {
  it('plays a first turn on a fresh game without errors, picks research and queues something', () => {
    const state = newGame('AI-FIRST');
    for (const p of state.players) {
      if (p.isHuman) continue;
      expect(() => runAiTurn(state, p.id)).not.toThrow();
      expect(p.research.current, p.name).toBeTruthy();
      const capital = state.systems[p.capitalSystemId!];
      expect(capital.colony!.queue.length, p.name).toBeGreaterThan(0);
      // memory stays plain JSON
      expect(JSON.parse(JSON.stringify(p.ai))).toEqual(p.ai);
    }
    expect(aiErrors(state)).toEqual([]);
    expect(validateState(state)).toEqual([]);
  });

  it('never throws on broken input', () => {
    const state = newGame('AI-ROBUST');
    expect(() => runAiTurn(state, 99)).not.toThrow();
    state.players[1].ai = null;
    expect(() => runAiTurn(state, 1)).not.toThrow();
    state.players[2].ai = { roles: 'nonsense', rivals: 3, designs: null } as never;
    expect(() => runAiTurn(state, 2)).not.toThrow();
    expect(getMemory(state.players[2]).errors).toBe(0);
  });

  it('runs a 30-turn smoke game cleanly, always researching, and claims systems', () => {
    const state = newGame('AI-SMOKE', 'small', 3);
    getMemory(state.players[0]).personality = 'coloniser';
    for (let i = 0; i < 30 && !state.winner; i++) {
      playRound(state);
      for (const p of state.players) if (p.alive) expect(p.research.current, `${p.name} turn ${state.turn}`).toBeTruthy();
      if (state.turn % 10 === 0) expect(validateState(state)).toEqual([]);
    }
    expect(aiErrors(state)).toEqual([]);
    expect(validateState(state)).toEqual([]);
    expect(state.turn).toBeGreaterThanOrEqual(30);
    for (const p of state.players) {
      const colonies = Object.values(state.systems).filter((s) => s.owner === p.id).length;
      expect(colonies, `${p.name} colonies by turn 30`).toBeGreaterThanOrEqual(2);
      expect(p.research.researched.length, `${p.name} techs`).toBeGreaterThan(0);
    }
  });

  it('does not use hidden information: a far-away enemy fleet it cannot see changes nothing', () => {
    const base = newGame('AI-FOG', 'medium', 3);
    getMemory(base.players[0]).personality = 'warlord';
    for (let i = 0; i < 24; i++) playRound(base);
    expect(base.winner).toBeNull();

    for (const ai of base.players.filter((p) => !p.isHuman)) {
      const a: GameState = JSON.parse(JSON.stringify(base));
      const b: GameState = JSON.parse(JSON.stringify(base));
      // a doom-stack of the human's on a hex this AI cannot see (ids chosen by hand so no id counter moves)
      const home = b.systems[b.players[0].capitalSystemId!];
      let hex = home.hex;
      if (b.players[ai.id].visible[key(hex)]) {
        const hidden = Object.values(b.tiles).find((t) => !b.players[ai.id].visible[key(t)] && t.terrain === 'empty');
        expect(hidden).toBeTruthy();
        hex = { q: hidden!.q, r: hidden!.r };
      }
      b.fleets['hidden-fleet'] = { id: 'hidden-fleet', owner: 0, name: 'Hidden', hex: { ...hex }, shipIds: [], movesLeft: 0, path: null };
      for (let i = 0; i < 12; i++) {
        const id = `hidden-ship-${i}`;
        b.ships[id] = { id, owner: 0, designId: 'p0-frigate', name: 'Hidden', hull: 86, armour: 30, fleetId: 'hidden-fleet', kills: 0 };
        b.fleets['hidden-fleet'].shipIds.push(id);
      }
      runAiTurn(a, ai.id);
      runAiTurn(b, ai.id);
      const view = (s: GameState): unknown => ({
        player: s.players[ai.id],
        fleets: Object.values(s.fleets).filter((f) => f.owner === ai.id),
        ships: Object.values(s.ships).filter((x) => x.owner === ai.id),
        systems: Object.values(s.systems).filter((x) => x.owner === ai.id),
        diplomacy: s.diplomacy,
        rng: s.rngState,
        nextId: s.nextId,
      });
      expect(view(b), ai.name).toEqual(view(a));
    }
  });

  it('only declares war on factions it has met', () => {
    const state = newGame('AI-WAR', 'small', 4, 'hard');
    state.players[0].isHuman = false;
    state.players[0].personality = 'warlord';
    state.players[0].ai = {};
    let wars = 0;
    for (let round = 0; round < 90 && !state.winner && state.phase !== 'gameover'; round++) {
      for (const p of state.players) {
        if (!p.alive) continue;
        const before: Record<number, { war: boolean; contact: boolean }> = {};
        for (const o of state.players) if (o.id !== p.id) before[o.id] = { war: atWar(state, p.id, o.id), contact: hasContact(state, p.id, o.id) };
        runAiTurn(state, p.id);
        for (const o of state.players) {
          if (o.id === p.id || before[o.id].war || !atWar(state, p.id, o.id)) continue;
          wars++;
          expect(before[o.id].contact, `${p.name} declared war on ${o.name} on turn ${state.turn} without contact`).toBe(true);
        }
        while (state.pendingBattles.length > 0) {
          const id = state.pendingBattles[0].id;
          resolvePendingAuto(state, id);
          state.pendingBattles = state.pendingBattles.filter((x) => x.id !== id);
        }
      }
      finishTurn(state);
    }
    expect(aiErrors(state)).toEqual([]);
    expect(wars).toBeGreaterThan(0);
  });

  it('has no wish to fight a faction whose colonies it has never found', () => {
    const state = makeTestState({ players: 2 });
    state.turn = 150;
    const ctx = buildContext(state, 1);
    expect(warDesire(ctx, 0, 10_000, true)).toBeLessThan(0);
  });
});
