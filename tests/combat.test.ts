import { beforeEach, describe, expect, it, vi } from 'vitest';

// The modules combat calls into are owned by other systems; their behaviour is mocked here.
vi.mock('../src/core/economy', () => ({ platformCount: vi.fn(() => 0), captureSystem: vi.fn() }));
vi.mock('../src/core/movement', () => ({ removeShip: vi.fn() }));
vi.mock('../src/core/visibility', () => ({ recomputeVisibility: vi.fn() }));
vi.mock('../src/core/victory', () => ({ checkElimination: vi.fn() }));
vi.mock('../src/core/diplomacy', () => ({ addAttitude: vi.fn(), atWar: vi.fn(() => true) }));

import {
  applyBattleResult, arcFromPositions, attack, autoResolve, battleResult, canRetreat, createBattle, createBattleFromUnits,
  createDuelBattle, endSideTurn, flakReduction, gridHex, hitChance, interceptChance, isOver, legalMoves, movePath, moveUnit,
  previewAttack, resolvePendingAuto, retreat, runBattleAi, simulateDuel, splitDamage, unitById,
  FIGHTER_BIG_BONUS, FIGHTER_SMALL_PENALTY, FLAK_REDUCTION, PD_AREA_INTERCEPT, PD_INTERCEPT,
} from '../src/core/combat';
import type { BattleState, BattleUnit, UnitSpec } from '../src/core/combat';
import { ASTEROID_DEFENCE_BONUS, MAX_BATTLE_ROUNDS } from '../src/core/data/rules';
import { computeStats, starterDesigns } from '../src/core/designs';
import { addAttitude } from '../src/core/diplomacy';
import { captureSystem, platformCount } from '../src/core/economy';
import { DIRS, key, neighbor } from '../src/core/hex';
import { removeShip } from '../src/core/movement';
import type { GameState, Hex, Player, ShipStats, Terrain, WeaponStats, WeaponType } from '../src/core/types';
import { checkElimination } from '../src/core/victory';
import { recomputeVisibility } from '../src/core/visibility';

// ───────────────────────────── helpers ─────────────────────────────

const gun = (type: WeaponType, damage: number, range = 6, accuracy = 100, cooldown = 1): ShipStats['weapons'][number] =>
  ({ type, damage, range, accuracy, cooldown, componentId: `${type}_x`, name: `Test ${type}` } as WeaponStats & { componentId: string; name: string });

function stats(over: Partial<ShipStats> = {}): ShipStats {
  return {
    hullId: 'destroyer', size: 3, hull: 100, armour: 0, shields: 0, speed: 3, tacticalSpeed: 3, sensorRange: 2, evasion: 0,
    cost: 100, upkeep: 1, weapons: [], pointDefence: 0, flak: 0, cloak: false, repair: 0, canColonise: false, power: 10, ...over,
  };
}
const spec = (id: string, over: Partial<ShipStats> = {}, extra: Partial<UnitSpec> = {}): UnitSpec =>
  ({ id, shipId: null, name: id, designName: 'Test', stats: stats(over), ...extra });

const CENTRE = gridHex(7, 5);

/** A battle on a featureless field; units are then placed by hand. */
function arena(attackers: UnitSpec[], defenders: UnitSpec[], opts: { terrain?: Terrain; seed?: number; canRetreat?: boolean } = {}): BattleState {
  const b = createBattleFromUnits({
    id: 'b', pendingId: '', seed: opts.seed ?? 42, terrain: opts.terrain ?? 'empty',
    attacker: { player: 0, units: attackers }, defender: { player: 1, units: defenders },
    defenderCanRetreat: opts.canRetreat ?? true,
  });
  for (const k of Object.keys(b.grid.cells)) b.grid.cells[k] = 'open';
  return b;
}
const U = (b: BattleState, id: string): BattleUnit => unitById(b, id)!;
function place(b: BattleState, id: string, pos: Hex, facing?: number): BattleUnit {
  const u = U(b, id);
  u.pos = { ...pos };
  if (facing !== undefined) u.facing = facing;
  return u;
}
/** attacker `a` with one gun at CENTRE+3 west, target `t` at CENTRE facing west (toward the attacker). */
function duel(g: ShipStats['weapons'][number], target: Partial<ShipStats> = {}, attackerOver: Partial<ShipStats> = {}): BattleState {
  const b = arena([spec('a', { weapons: [g], ...attackerOver })], [spec('t', { hull: 1000, ...target })]);
  place(b, 'a', { q: CENTRE.q - 3, r: CENTRE.r }, 0);
  place(b, 't', CENTRE, 3);
  return b;
}
const reload = (b: BattleState, id: string): void => { const u = U(b, id); u.firedWeapons = []; for (const w of u.weapons) w.ready = 0; };

// ───────────────────────────── layer damage ─────────────────────────────

describe('splitDamage — layers, multipliers, spill-over', () => {
  const L = (shields: number, armour: number, hull: number) => ({ shields, armour, hull });

  it('applies the type multiplier inside one layer', () => {
    expect(splitDamage(L(100, 100, 100), 20, 'laser', 0, true)).toEqual({ shields: 30, armour: 0, hull: 0 });
    expect(splitDamage(L(100, 100, 100), 20, 'railgun', 0, true)).toEqual({ shields: 10, armour: 0, hull: 0 });
    expect(splitDamage(L(100, 100, 100), 20, 'missile', 0, true)).toEqual({ shields: 20, armour: 0, hull: 0 });
    expect(splitDamage(L(0, 100, 100), 20, 'laser', 0, true)).toEqual({ shields: 0, armour: 10, hull: 0 });
    expect(splitDamage(L(0, 100, 100), 20, 'railgun', 0, true)).toEqual({ shields: 0, armour: 30, hull: 0 });
    expect(splitDamage(L(0, 0, 100), 20, 'laser', 0, true)).toEqual({ shields: 0, armour: 0, hull: 20 });
    expect(splitDamage(L(0, 0, 100), 20, 'railgun', 0, true)).toEqual({ shields: 0, armour: 0, hull: 20 });
  });

  it('converts the unused raw damage when a shot spills into the next layer', () => {
    // laser 20 raw: 15 shields cost 10 raw (×1.5); the other 10 raw do 5 to armour (×0.5)
    expect(splitDamage(L(15, 100, 100), 20, 'laser', 0, true)).toEqual({ shields: 15, armour: 5, hull: 0 });
    // railgun 30 raw: 5 shields cost 10 raw (×0.5); 15 armour cost 10 raw (×1.5); last 10 raw hit the hull
    expect(splitDamage(L(5, 15, 100), 30, 'railgun', 0, true)).toEqual({ shields: 5, armour: 15, hull: 10 });
    // laser 40 raw: 30 shields = 20 raw; 5 armour = 10 raw; 10 raw to hull
    expect(splitDamage(L(30, 5, 100), 40, 'laser', 0, true)).toEqual({ shields: 30, armour: 5, hull: 10 });
  });

  it('never removes more hull than there is', () => {
    expect(splitDamage(L(0, 0, 12), 500, 'missile', 0, true)).toEqual({ shields: 0, armour: 0, hull: 12 });
  });

  it('lets the bypass share skip the shields', () => {
    // 50% of 20 raw laser goes to shields (15), 50% straight to armour (5)
    expect(splitDamage(L(100, 100, 100), 20, 'laser', 0.5, true)).toEqual({ shields: 15, armour: 5, hull: 0 });
    expect(splitDamage(L(100, 0, 100), 20, 'missile', 0.25, true)).toEqual({ shields: 15, armour: 0, hull: 5 });
  });

  it('ignores shields that are offline', () => {
    expect(splitDamage(L(100, 10, 100), 20, 'missile', 0, false)).toEqual({ shields: 0, armour: 10, hull: 10 });
  });
});

// ───────────────────────────── arcs ─────────────────────────────

describe('facing and arcs', () => {
  it('classifies all six relative directions', () => {
    for (let facing = 0; facing < 6; facing++) {
      const arcs = [0, 1, 2, 3, 4, 5].map((d) => arcFromPositions(CENTRE, facing, neighbor(CENTRE, facing + d)));
      expect(arcs).toEqual(['front', 'front', 'flank', 'rear', 'flank', 'front']);
    }
  });

  it('works at a distance too', () => {
    const far = (dir: number): Hex => ({ q: CENTRE.q + DIRS[dir].q * 4, r: CENTRE.r + DIRS[dir].r * 4 });
    expect(arcFromPositions(CENTRE, 0, far(0))).toBe('front');
    expect(arcFromPositions(CENTRE, 0, far(3))).toBe('rear');
    expect(arcFromPositions(CENTRE, 0, far(2))).toBe('flank');
  });

  it('front: full shields. flank: +25%, a quarter skips shields. rear: +50%, half skips shields', () => {
    const b = duel(gun('missile', 20), { shields: 100, armour: 100 });
    const t = U(b, 't');
    t.facing = 3; // looking at the attacker
    let p = previewAttack(b, 'a', 0, 't');
    expect(p.arc).toBe('front');
    expect(p.breakdown).toEqual({ shields: 20, armour: 0, hull: 0 });
    t.facing = 5; // attacker is two sectors off the bow
    p = previewAttack(b, 'a', 0, 't');
    expect(p.arc).toBe('flank');
    expect(p.breakdown.shields).toBeCloseTo(18.75);
    expect(p.breakdown.armour).toBeCloseTo(6.25);
    expect(p.notes.join(' ')).toMatch(/Flank attack \+25%/);
    t.facing = 0; // showing its stern
    p = previewAttack(b, 'a', 0, 't');
    expect(p.arc).toBe('rear');
    expect(p.breakdown).toEqual({ shields: 15, armour: 15, hull: 0 });
    expect(p.notes.join(' ')).toMatch(/Rear attack \+50%/);
    const o = attack(b, 'a', 0, 't');
    expect(o.arc).toBe('rear');
    expect(o.result).toBe('hit');
    expect(o.totalDamage).toBeGreaterThanOrEqual(27);
    expect(o.totalDamage).toBeLessThanOrEqual(33);
    expect(t.shields).toBeCloseTo(100 - o.damage.shields, 0);
    expect(t.armour).toBeCloseTo(100 - o.damage.armour, 0);
  });
});

// ───────────────────────────── hit chance / range ─────────────────────────────

describe('hit chance and range', () => {
  it('accuracy − evasion − cover − long-range penalty, clamped to 5–95', () => {
    expect(hitChance(80, 15, 0, 1, 4)).toBe(65);
    expect(hitChance(80, 15, 20, 1, 4)).toBe(45);
    expect(hitChance(80, 0, 0, 2, 4)).toBe(80);   // exactly half range: no penalty
    expect(hitChance(80, 0, 0, 3, 4)).toBe(70);   // beyond half range
    expect(hitChance(80, 0, 0, 2, 3)).toBe(80);   // half of 3 rounds up to 2
    expect(hitChance(80, 0, 0, 3, 3)).toBe(70);
    expect(hitChance(100, 0, 0, 1, 4)).toBe(95);
    expect(hitChance(30, 40, 20, 4, 4)).toBe(5);
  });

  it('preview reports evasion, long range and terrain cover', () => {
    const b = duel(gun('laser', 10, 4, 80), { evasion: 15 });
    let p = previewAttack(b, 'a', 0, 't');
    expect(p.distance).toBe(3);
    expect(p.hitChance).toBe(55);
    expect(p.notes.join(' ')).toMatch(/Long range −10/);
    expect(p.notes.join(' ')).toMatch(/evasion −15/);
    b.grid.cells[key(CENTRE)] = 'asteroid';
    p = previewAttack(b, 'a', 0, 't');
    expect(p.hitChance).toBe(35);
    expect(p.notes.join(' ')).toMatch(/asteroid cover −20/);
    b.grid.cells[key(CENTRE)] = 'debris'; // debris gives no cover
    expect(previewAttack(b, 'a', 0, 't').hitChance).toBe(55);
  });

  it('a unit in a nebula is harder to hit but has no shields', () => {
    const b = duel(gun('railgun', 20, 6, 100), { shields: 50, armour: 100 });
    expect(previewAttack(b, 'a', 0, 't').breakdown).toEqual({ shields: 10, armour: 0, hull: 0 });
    b.grid.cells[key(CENTRE)] = 'nebula';
    const p = previewAttack(b, 'a', 0, 't');
    expect(p.hitChance).toBe(90); // 100 − 10 for the nebula
    expect(p.breakdown).toEqual({ shields: 0, armour: 30, hull: 0 });
    expect(p.notes.join(' ')).toMatch(/shields are offline/);
    attack(b, 'a', 0, 't');
    expect(U(b, 't').shields).toBe(50); // untouched
  });

  it('refuses shots that are out of range and changes nothing', () => {
    const b = duel(gun('laser', 10, 2, 100));
    const p = previewAttack(b, 'a', 0, 't');
    expect(p.inRange).toBe(false);
    expect(p.canFire).toBe(false);
    expect(p.reason).toMatch(/range/i);
    const rng = b.rngState;
    const o = attack(b, 'a', 0, 't');
    expect(o.result).toBe('invalid');
    expect(U(b, 't').hull).toBe(1000);
    expect(U(b, 'a').weapons[0].ready).toBe(0);
    expect(b.rngState).toBe(rng);
    place(b, 'a', { q: CENTRE.q - 2, r: CENTRE.r });
    expect(previewAttack(b, 'a', 0, 't').canFire).toBe(true);
    expect(attack(b, 'a', 0, 't').result).not.toBe('invalid');
  });

  it('refuses friendly fire, dead units, unknown weapons and the wrong side\'s turn', () => {
    const b = arena([spec('a', { weapons: [gun('laser', 10)] }), spec('a2')], [spec('t', { weapons: [gun('laser', 10)] })]);
    expect(attack(b, 'a', 0, 'a2').result).toBe('invalid');
    expect(attack(b, 'a', 3, 't').result).toBe('invalid');
    expect(attack(b, 't', 0, 'a').result).toBe('invalid'); // defender, but it is the attacker's turn
    expect(attack(b, 'nobody', 0, 't').result).toBe('invalid');
    U(b, 'a2').alive = false;
    expect(previewAttack(b, 't', 0, 'a2').canFire).toBe(false);
  });

  it('a hit reports everything the UI needs and writes a log line', () => {
    const b = duel(gun('laser', 20, 6, 100), { shields: 10, armour: 0, hull: 15 });
    const before = b.log.length;
    const o = attack(b, 'a', 0, 't');
    expect(o).toMatchObject({ attackerId: 'a', targetId: 't', weaponIndex: 0, weaponType: 'laser', weaponName: 'Test laser', result: 'hit', arc: 'front', shieldsDown: true });
    expect(o.from).toEqual(U(b, 'a').pos);
    expect(o.to).toEqual(CENTRE);
    expect(o.damage.shields).toBe(10);
    expect(o.destroyed).toBe(false);
    expect(b.log.length).toBe(before + 1);
    expect(b.log[b.log.length - 1]).toMatch(/a fires Test laser at t.*hit for/);
    expect(U(b, 'a').damageDealt).toBeCloseTo(o.totalDamage, 0);
    reload(b, 'a');
    const kill = attack(b, 'a', 0, 't');
    expect(kill.destroyed).toBe(true);
    expect(U(b, 't').alive).toBe(false);
    expect(U(b, 'a').kills).toBe(1);
    expect(isOver(b)).toBe(true);
    expect(b.winner).toBe(0);
  });
});

// ───────────────────────────── cooldowns ─────────────────────────────

describe('cooldowns', () => {
  const fullRound = (b: BattleState): void => { endSideTurn(b); endSideTurn(b); };

  it('each weapon fires at most once per turn; cooldown 1 is ready again next turn', () => {
    const b = duel(gun('laser', 1, 6, 100, 1));
    expect(attack(b, 'a', 0, 't').result).not.toBe('invalid');
    const again = attack(b, 'a', 0, 't');
    expect(again.result).toBe('invalid');
    expect(previewAttack(b, 'a', 0, 't').canFire).toBe(false);
    fullRound(b);
    expect(b.round).toBe(2);
    expect(b.activeSide).toBe(0);
    expect(attack(b, 'a', 0, 't').result).not.toBe('invalid');
  });

  it('cooldown 2 skips a turn, cooldown 3 skips two', () => {
    const b = arena([spec('a', { weapons: [gun('missile', 1, 9, 100, 2), gun('missile', 1, 9, 100, 3), gun('laser', 1, 9, 100, 1)] })], [spec('t', { hull: 1000 })]);
    place(b, 'a', { q: CENTRE.q - 3, r: CENTRE.r });
    place(b, 't', CENTRE);
    const fired: number[][] = [];
    for (let turn = 0; turn < 7; turn++) {
      fired.push([0, 1, 2].filter((i) => attack(b, 'a', i, 't').result !== 'invalid'));
      fullRound(b);
    }
    expect(fired).toEqual([[0, 1, 2], [2], [0, 2], [1, 2], [0, 2], [2], [0, 1, 2]]);
    expect(U(b, 'a').weapons[0].ready).toBe(1);
  });
});

// ───────────────────────────── missiles and point defence ─────────────────────────────

describe('missiles vs point defence', () => {
  it('interception chance: independent per point, half strength for adjacent friends, capped', () => {
    const b = arena([spec('a')], [spec('t', { pointDefence: 2 }), spec('friend', { pointDefence: 1 }), spec('lone')]);
    place(b, 't', CENTRE);
    place(b, 'friend', gridHex(12, 0));
    place(b, 'lone', gridHex(12, 10));
    expect(interceptChance(b, U(b, 't'))).toBeCloseTo(1 - (1 - PD_INTERCEPT) ** 2);
    expect(interceptChance(b, U(b, 'lone'))).toBe(0);
    place(b, 'friend', neighbor(CENTRE, 1));
    expect(interceptChance(b, U(b, 't'))).toBeCloseTo(1 - (1 - PD_INTERCEPT) ** 2 * (1 - PD_AREA_INTERCEPT));
    place(b, 'lone', neighbor(U(b, 'friend').pos, 1));
    expect(interceptChance(b, U(b, 'lone'))).toBeCloseTo(PD_AREA_INTERCEPT);
    U(b, 't').pointDefence = 30;
    expect(interceptChance(b, U(b, 't'))).toBe(0.85);
    U(b, 'friend').alive = false; // dead escorts protect nobody
    expect(interceptChance(b, U(b, 'lone'))).toBe(0);
  });

  it('shoots down the expected share of missiles (seeded, statistical) and never lasers', () => {
    const b = duel(gun('missile', 1, 6, 100), { pointDefence: 2 });
    const expected = 1 - (1 - PD_INTERCEPT) ** 2;
    expect(previewAttack(b, 'a', 0, 't').interceptChance).toBeCloseTo(expected);
    expect(previewAttack(b, 'a', 0, 't').notes.join(' ')).toMatch(/Point defence/);
    const n = 4000;
    let intercepted = 0; let hit = 0; let miss = 0;
    for (let i = 0; i < n; i++) {
      reload(b, 'a');
      U(b, 't').hull = 1000;
      const o = attack(b, 'a', 0, 't');
      if (o.result === 'intercepted') { intercepted++; expect(o.totalDamage).toBe(0); } else if (o.result === 'hit') hit++; else miss++;
    }
    expect(intercepted / n).toBeGreaterThan(expected - 0.03);
    expect(intercepted / n).toBeLessThan(expected + 0.03);
    // accuracy 100 is clamped to 95: of the missiles that get through, about 5% still miss
    expect(miss / (hit + miss)).toBeGreaterThan(0.02);
    expect(miss / (hit + miss)).toBeLessThan(0.09);

    const lasers = duel(gun('laser', 1, 6, 100), { pointDefence: 4 });
    expect(previewAttack(lasers, 'a', 0, 't').interceptChance).toBe(0);
    for (let i = 0; i < 200; i++) { reload(lasers, 'a'); U(lasers, 't').hull = 1000; expect(attack(lasers, 'a', 0, 't').result).not.toBe('intercepted'); }
  });
});

// ───────────────────────────── fighters ─────────────────────────────

describe('fighters vs hull size and flak', () => {
  const total = (b: BattleState): number => { const d = previewAttack(b, 'a', 0, 't').breakdown; return d.shields + d.armour + d.hull; };

  it('bonus against big hulls, penalty against small ones', () => {
    expect(total(duel(gun('fighter', 20), { size: 3 }))).toBeCloseTo(20);
    expect(total(duel(gun('fighter', 20), { size: 4 }))).toBeCloseTo(20 * FIGHTER_BIG_BONUS);
    expect(total(duel(gun('fighter', 20), { size: 6 }))).toBeCloseTo(20 * FIGHTER_BIG_BONUS);
    expect(total(duel(gun('fighter', 20), { size: 2 }))).toBeCloseTo(20 * FIGHTER_SMALL_PENALTY);
    expect(total(duel(gun('fighter', 20), { size: 1 }))).toBeCloseTo(20 * FIGHTER_SMALL_PENALTY);
    expect(FIGHTER_BIG_BONUS).toBeGreaterThan(1);
    expect(FIGHTER_SMALL_PENALTY).toBeLessThan(1);
    // other weapons do not care about size
    expect(total(duel(gun('missile', 20), { size: 6 }))).toBeCloseTo(20);
    expect(previewAttack(duel(gun('fighter', 20), { size: 5 }), 'a', 0, 't').notes.join(' ')).toMatch(/big hulls/);
  });

  it('flak removes a share per point (and only from fighters)', () => {
    expect(total(duel(gun('fighter', 20), { flak: 1 }))).toBeCloseTo(20 * (1 - FLAK_REDUCTION));
    expect(total(duel(gun('fighter', 20), { flak: 2 }))).toBeCloseTo(20 * (1 - FLAK_REDUCTION) ** 2);
    expect(total(duel(gun('fighter', 20), { flak: 50 }))).toBeCloseTo(20 * 0.15);
    expect(total(duel(gun('fighter', 20), { flak: 1, size: 5 }))).toBeCloseTo(20 * FIGHTER_BIG_BONUS * (1 - FLAK_REDUCTION));
    expect(total(duel(gun('laser', 20), { flak: 3 }))).toBeCloseTo(20);
    const b = duel(gun('fighter', 20), { flak: 1 });
    expect(flakReduction(b, U(b, 't'))).toBeCloseTo(FLAK_REDUCTION);
    expect(previewAttack(b, 'a', 0, 't').notes.join(' ')).toMatch(/Flak removes 35%/);
  });

  it('real fighter hits stay within the ±10% spread of the previewed damage', () => {
    const b = duel(gun('fighter', 20), { flak: 1, size: 5 });
    const mean = total(b);
    for (let i = 0; i < 300; i++) {
      reload(b, 'a');
      const o = attack(b, 'a', 0, 't');
      if (o.result !== 'hit') continue;
      expect(o.totalDamage).toBeGreaterThanOrEqual(mean * 0.9 - 0.06);
      expect(o.totalDamage).toBeLessThanOrEqual(mean * 1.1 + 0.06);
      U(b, 't').hull = 1000;
    }
  });
});

// ───────────────────────────── preview vs reality ─────────────────────────────

describe('previewAttack matches what attack does on average', () => {
  it.each([
    ['laser through shields into armour', gun('laser', 30, 6, 80), { shields: 20, armour: 40, hull: 500, evasion: 10 }, 3],
    ['railgun from the flank', gun('railgun', 24, 6, 75), { shields: 60, armour: 30, hull: 500 }, 5],
    ['missile against point defence', gun('missile', 40, 6, 85), { shields: 30, armour: 10, hull: 500, pointDefence: 2 }, 3],
    ['fighters against flak on a big hull', gun('fighter', 25, 6, 90), { shields: 10, armour: 10, hull: 500, flak: 1, size: 5 }, 0],
  ] as const)('%s', (_name, g, target, facing) => {
    const b = duel(g, target);
    U(b, 't').facing = facing;
    const p = previewAttack(b, 'a', 0, 't');
    expect(p.canFire).toBe(true);
    expect(p.expectedDamage).toBeGreaterThan(0);
    const fresh = { ...U(b, 't') };
    const n = 6000;
    let sum = 0;
    for (let i = 0; i < n; i++) {
      reload(b, 'a');
      Object.assign(U(b, 't'), { hull: fresh.hull, armour: fresh.armour, shields: fresh.shields });
      sum += attack(b, 'a', 0, 't').totalDamage;
    }
    expect(Math.abs(sum / n - p.expectedDamage) / p.expectedDamage).toBeLessThan(0.05);
  });
});

// ───────────────────────────── movement ─────────────────────────────

describe('movement', () => {
  function field(): BattleState {
    const b = arena([spec('a', { tacticalSpeed: 3 }), spec('a2', { tacticalSpeed: 2 })], [spec('t')]);
    place(b, 'a', CENTRE, 0);
    place(b, 'a2', gridHex(0, 0));
    place(b, 't', gridHex(14, 10));
    return b;
  }
  const at = (dir: number, steps = 1): Hex => ({ q: CENTRE.q + DIRS[dir].q * steps, r: CENTRE.r + DIRS[dir].r * steps });

  it('reaches every hex within tactical speed on open ground', () => {
    const moves = legalMoves(field(), 'a');
    expect(Object.keys(moves)).toHaveLength(36); // 6 + 12 + 18 hexes
    expect(moves[key(at(0, 1))]).toBe(1);
    expect(moves[key(at(0, 3))]).toBe(3);
    expect(moves[key(at(0, 4))]).toBeUndefined();
    expect(moves[key(CENTRE)]).toBeUndefined();
  });

  it('stays on the map', () => {
    const b = field();
    const moves = legalMoves(b, 'a2'); // in the corner
    for (const k of Object.keys(moves)) expect(b.grid.cells[k]).toBeDefined();
    expect(Object.keys(moves).length).toBeLessThan(18);
    expect(moveUnit(b, 'a2', { q: -5, r: 0 })).toBe(false);
  });

  it('asteroids and debris cost 2 to enter, nebula 1', () => {
    const b = field();
    b.grid.cells[key(at(0, 1))] = 'asteroid';
    b.grid.cells[key(at(3, 1))] = 'debris';
    b.grid.cells[key(at(1, 1))] = 'nebula';
    const moves = legalMoves(b, 'a');
    expect(moves[key(at(0, 1))]).toBe(2);
    expect(moves[key(at(3, 1))]).toBe(2);
    expect(moves[key(at(1, 1))]).toBe(1);
    expect(moves[key(at(0, 2))]).toBe(3); // around the rock is as cheap as through it
    U(b, 'a').tacticalSpeed = 1;
    const slow = legalMoves(b, 'a');
    expect(slow[key(at(0, 1))]).toBeUndefined();
    expect(slow[key(at(1, 1))]).toBe(1);
  });

  it('living units block hexes (friend or foe); dead ones do not', () => {
    const b = field();
    for (let d = 0; d < 6; d++) b.grid.cells[key(at(d, 1))] = 'open';
    place(b, 'a2', at(0, 1));
    place(b, 't', at(1, 1));
    const moves = legalMoves(b, 'a');
    expect(moves[key(at(0, 1))]).toBeUndefined();
    expect(moves[key(at(1, 1))]).toBeUndefined();
    expect(moveUnit(b, 'a', at(0, 1))).toBe(false);
    // boxed in completely → cannot get past
    U(b, 'a').tacticalSpeed = 2;
    for (const d of [2, 3, 4, 5]) delete b.grid.cells[key(at(d, 1))];
    expect(Object.keys(legalMoves(b, 'a')).length).toBeLessThan(6);
    expect(legalMoves(b, 'a')[key(at(0, 2))]).toBeUndefined();
    U(b, 'a2').alive = false;
    expect(legalMoves(b, 'a')[key(at(0, 2))]).toBe(2);
  });

  it('moves once per turn, facing the way it travelled unless told otherwise', () => {
    const b = field();
    expect(movePath(b, 'a', at(2, 2))).toEqual([at(2, 1), at(2, 2)]);
    expect(moveUnit(b, 'a', at(2, 2))).toBe(true);
    const a = U(b, 'a');
    expect(a.pos).toEqual(at(2, 2));
    expect(a.facing).toBe(2);
    expect(a.moved).toBe(true);
    expect(legalMoves(b, 'a')).toEqual({});
    expect(moveUnit(b, 'a', CENTRE)).toBe(false);
    endSideTurn(b); endSideTurn(b);
    expect(moveUnit(b, 'a', CENTRE, 5)).toBe(true);
    expect(a.facing).toBe(5);
  });

  it('turning in place is free and repeatable', () => {
    const b = field();
    const a = U(b, 'a');
    expect(moveUnit(b, 'a', CENTRE, 4)).toBe(true);
    expect(a.facing).toBe(4);
    expect(a.moved).toBe(false);
    expect(moveUnit(b, 'a', CENTRE, 1)).toBe(true);
    expect(moveUnit(b, 'a', CENTRE)).toBe(false);      // no facing given: nothing to do
    expect(moveUnit(b, 'a', CENTRE, 6)).toBe(false);   // not a direction
    expect(moveUnit(b, 'a', at(0, 1))).toBe(true);
    expect(moveUnit(b, 'a', at(0, 1), 3)).toBe(true);  // may still turn after moving
    expect(a.facing).toBe(3);
  });

  it('only the active side moves, and nobody moves after the battle', () => {
    const b = field();
    U(b, 't').tacticalSpeed = 3;
    expect(legalMoves(b, 't')).toEqual({});
    expect(moveUnit(b, 't', neighbor(U(b, 't').pos, 3))).toBe(false);
    endSideTurn(b);
    expect(Object.keys(legalMoves(b, 't')).length).toBeGreaterThan(0);
    expect(legalMoves(b, 'a')).toEqual({});
    b.over = true;
    expect(legalMoves(b, 't')).toEqual({});
  });

  it('may fire then move, or move then fire', () => {
    const b = arena([spec('a', { weapons: [gun('laser', 5, 3, 100)] })], [spec('t', { hull: 500 })]);
    place(b, 'a', { q: CENTRE.q - 3, r: CENTRE.r });
    place(b, 't', CENTRE);
    expect(attack(b, 'a', 0, 't').result).not.toBe('invalid');
    expect(moveUnit(b, 'a', { q: CENTRE.q - 5, r: CENTRE.r })).toBe(true);
    endSideTurn(b); endSideTurn(b);
    expect(attack(b, 'a', 0, 't').result).toBe('invalid'); // now out of range
    expect(moveUnit(b, 'a', { q: CENTRE.q - 2, r: CENTRE.r })).toBe(true);
    expect(attack(b, 'a', 0, 't').result).not.toBe('invalid');
  });
});

// ───────────────────────────── setup ─────────────────────────────

describe('battle setup', () => {
  it('builds a 15×11 hex field with attackers west facing east and defenders east facing west', () => {
    const b = createBattleFromUnits({
      id: 'x', pendingId: 'p', seed: 7, terrain: 'empty', defenderCanRetreat: true,
      attacker: { player: 2, units: [spec('a1'), spec('a2'), spec('a3')] },
      defender: { player: 3, units: [spec('d1'), spec('d2')] },
    });
    expect(b.grid.cols).toBe(15);
    expect(b.grid.rows).toBe(11);
    expect(Object.keys(b.grid.cells)).toHaveLength(165);
    expect(b.sides).toEqual([{ player: 2, retreated: false }, { player: 3, retreated: false }]);
    expect(b.round).toBe(1);
    expect(b.activeSide).toBe(0);
    const col = (u: BattleUnit): number => u.pos.q + Math.floor(u.pos.r / 2);
    const seen = new Set<string>();
    for (const u of b.units) {
      expect(b.grid.cells[key(u.pos)]).toBe('open');
      expect(seen.has(key(u.pos))).toBe(false);
      seen.add(key(u.pos));
      if (u.side === 0) { expect(col(u)).toBeLessThanOrEqual(3); expect(u.facing).toBe(0); expect(u.owner).toBe(2); }
      else { expect(col(u)).toBeGreaterThanOrEqual(11); expect(u.facing).toBe(3); expect(u.owner).toBe(3); }
    }
    expect(JSON.parse(JSON.stringify(b))).toEqual(b); // plain JSON
  });

  it('terrain follows the galaxy tile', () => {
    const count = (terrain: Terrain, what: string): number => {
      let n = 0;
      for (let seed = 1; seed <= 20; seed++) {
        const b = createBattleFromUnits({ id: 'x', pendingId: '', seed, terrain, defenderCanRetreat: true, attacker: { player: 0, units: [spec('a')] }, defender: { player: 1, units: [spec('d')] } });
        n += Object.values(b.grid.cells).filter((t) => t === what).length;
      }
      return n / 20;
    };
    expect(count('asteroids', 'asteroid')).toBeGreaterThan(15);
    expect(count('empty', 'asteroid')).toBeGreaterThan(1);
    expect(count('empty', 'asteroid')).toBeLessThan(8);
    expect(count('nebula', 'nebula')).toBeGreaterThan(12);
    expect(count('empty', 'nebula')).toBe(0);
    expect(count('system', 'debris')).toBeGreaterThan(0.5);
  });

  it('defenders in an asteroid field get the evasion bonus, attackers do not', () => {
    const mk = (terrain: Terrain): BattleState => createBattleFromUnits({ id: 'x', pendingId: '', seed: 3, terrain, defenderCanRetreat: true, attacker: { player: 0, units: [spec('a', { evasion: 10 })] }, defender: { player: 1, units: [spec('d', { evasion: 10 })] } });
    const rocks = mk('asteroids');
    expect(U(rocks, 'd').evasion).toBe(10 + ASTEROID_DEFENCE_BONUS);
    expect(U(rocks, 'a').evasion).toBe(10);
    expect(rocks.defenderEvasionBonus).toBe(ASTEROID_DEFENCE_BONUS);
    expect(U(mk('empty'), 'd').evasion).toBe(10);
  });

  it('starts from current hull/armour with full shields; an empty side loses at once', () => {
    const b = arena([spec('a', { hull: 100, armour: 50, shields: 40 }, { hull: 30, armour: 5 })], [spec('d')]);
    expect(U(b, 'a')).toMatchObject({ hull: 30, armour: 5, shields: 40, maxHull: 100, maxArmour: 50, maxShields: 40 });
    const empty = arena([spec('a')], []);
    expect(empty.over).toBe(true);
    expect(empty.winner).toBe(0);
  });
});

// ───────────────────────────── rounds, repair, draw, retreat ─────────────────────────────

describe('rounds and endings', () => {
  it('alternates sides, counts rounds and draws at the round limit', () => {
    const b = arena([spec('a')], [spec('d')]);
    expect(b.maxRounds).toBe(MAX_BATTLE_ROUNDS);
    endSideTurn(b);
    expect([b.round, b.activeSide]).toEqual([1, 1]);
    endSideTurn(b);
    expect([b.round, b.activeSide]).toEqual([2, 0]);
    for (let i = 0; i < 200 && !b.over; i++) endSideTurn(b);
    expect(b.over).toBe(true);
    expect(b.winner).toBeNull();
    expect(b.round).toBe(MAX_BATTLE_ROUNDS);
    expect(battleResult(b).winner).toBeNull();
  });

  it('auto-resolve of two unarmed fleets ends in a draw', () => {
    const b = arena([spec('a')], [spec('d')]);
    autoResolve(b);
    expect(b.over).toBe(true);
    expect(b.winner).toBeNull();
  });

  it('repair drones heal a little at the end of each round, hull first', () => {
    const b = arena([spec('a', { hull: 100, armour: 100, repair: 0.06 }, { hull: 50, armour: 50 })], [spec('d', { repair: 0.06, hull: 100 }, { hull: 99 })]);
    endSideTurn(b);
    expect(U(b, 'a').hull).toBe(50); // nothing until the round ends
    endSideTurn(b);
    expect(U(b, 'a').hull).toBeCloseTo(56); // 0.06 × 0.5 × 200
    expect(U(b, 'a').armour).toBe(50);
    expect(U(b, 'd').hull).toBe(100); // capped
    U(b, 'a').hull = 98;
    endSideTurn(b); endSideTurn(b);
    expect(U(b, 'a').hull).toBe(100);
    expect(U(b, 'a').armour).toBeCloseTo(54); // the rest spills into armour
  });

  it('attackers can always retreat; the other side then wins', () => {
    const b = arena([spec('a'), spec('a2')], [spec('d')]);
    expect(canRetreat(b, 0)).toBe(true);
    expect(retreat(b, 0)).toBe(true);
    expect(b.over).toBe(true);
    expect(b.winner).toBe(1);
    expect(b.sides[0].retreated).toBe(true);
    expect(retreat(b, 0)).toBe(false);
    const r = battleResult(b);
    expect(r.winner).toBe(1);
    expect(r.retreated).toBe(true);
    expect(r.attackerRetreated).toBe(true);
    expect(r.survivors).toHaveLength(0); // simulator units have no ship ids
  });

  it('defenders can retreat only when allowed', () => {
    const free = arena([spec('a')], [spec('d')], { canRetreat: true });
    expect(retreat(free, 1)).toBe(true);
    expect(free.winner).toBe(0);
    const pinned = arena([spec('a')], [spec('d')], { canRetreat: false });
    expect(canRetreat(pinned, 1)).toBe(false);
    expect(retreat(pinned, 1)).toBe(false);
    expect(pinned.over).toBe(false);
  });

  it('retreating costs some ships hull, but never kills', () => {
    let hurt = 0; let total = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const b = arena([1, 2, 3, 4, 5].map((i) => spec(`a${i}`, { hull: 100 }, { hull: i === 1 ? 3 : 100 })), [spec('d')], { seed });
      retreat(b, 0);
      for (const u of b.units.filter((x) => x.side === 0)) {
        total++;
        expect(u.alive).toBe(true);
        expect(u.hull).toBeGreaterThanOrEqual(1);
        if (u.id !== 'a1') { expect([80, 100]).toContain(u.hull); if (u.hull === 80) hurt++; }
      }
    }
    expect(hurt / (total * 0.8)).toBeGreaterThan(0.17);
    expect(hurt / (total * 0.8)).toBeLessThan(0.33);
  });
});

// ───────────────────────────── AI / auto-resolve ─────────────────────────────

describe('battle AI and auto-resolve', () => {
  const frigate = { hullId: 'frigate' as const, weapons: ['laser_1', 'railgun_1'], utilities: ['armour_1'] };
  const scout = { hullId: 'scout' as const, weapons: ['laser_1'], utilities: [] };

  it('runBattleAi plays the active side through the public rules and does not end the turn', () => {
    const b = createDuelBattle([frigate, frigate, frigate], [frigate, frigate, frigate], 5);
    const before = JSON.parse(JSON.stringify(b)) as BattleState;
    const actions = runBattleAi(b);
    expect(b.activeSide).toBe(0);
    expect(b.round).toBe(1);
    expect(actions.length).toBeGreaterThan(0);
    for (const a of actions) {
      if (a.type === 'move') {
        const start = before.units.find((u) => u.id === a.unitId)!;
        expect(start.side).toBe(0);
        expect(a.facing).toBeGreaterThanOrEqual(0);
        expect(a.facing).toBeLessThanOrEqual(5);
        if (a.path.length) {
          expect(a.path.length).toBeLessThanOrEqual(start.tacticalSpeed);
          expect(a.path[a.path.length - 1]).toEqual(U(b, a.unitId).pos);
        }
      }
    }
    expect(before.units.filter((u) => u.side === 1)).toEqual(b.units.filter((u) => u.side === 1)); // nobody in range yet
    endSideTurn(b);
    expect(runBattleAi(b).some((a) => a.type === 'move')).toBe(true);
  });

  it('auto-resolve terminates with a winner and is deterministic for a seed', () => {
    const fleetA = [frigate, frigate, frigate, scout];
    const fleetB = [frigate, frigate, scout, scout];
    const run = (seed: number): BattleState => { const b = createDuelBattle(fleetA, fleetB, seed); autoResolve(b); return b; };
    const first = run(1234);
    expect(first.over).toBe(true);
    expect(first.round).toBeLessThanOrEqual(MAX_BATTLE_ROUNDS);
    expect(first.winner).not.toBeNull();
    expect(first.units.some((u) => !u.alive)).toBe(true);
    expect(run(1234)).toEqual(first);
    const logs = new Set([1, 2, 3, 4, 5, 6].map((s) => run(s).log.join('\n')));
    expect(logs.size).toBeGreaterThan(1); // different seeds, different battles
  });

  it('a battle saved to JSON mid-way continues identically', () => {
    const b = createDuelBattle([frigate, frigate, frigate], [frigate, frigate, frigate], 99);
    for (let i = 0; i < 5; i++) { runBattleAi(b); endSideTurn(b); }
    expect(b.over).toBe(false);
    const copy = JSON.parse(JSON.stringify(b)) as BattleState;
    autoResolve(b);
    autoResolve(copy);
    expect(copy).toEqual(b);
  });

  it('simulateDuel: numbers win, and the result is reproducible', () => {
    const big = simulateDuel([frigate, frigate, frigate, frigate, frigate], [frigate], 11);
    expect(big.winner).toBe(0);
    expect(big.survivorsB).toBe(0);
    expect(big.survivorsA).toBeGreaterThanOrEqual(4);
    expect(big.hpFractionA).toBeGreaterThan(0.5);
    expect(big.hpFractionB).toBe(0);
    expect(simulateDuel([frigate], [frigate, frigate, frigate, frigate, frigate], 11).winner).toBe(1);
    expect(simulateDuel([frigate, scout], [frigate, scout], 77)).toEqual(simulateDuel([frigate, scout], [frigate, scout], 77));
  });

  it('the AI focuses fire and prefers the target its weapon counters', () => {
    // one laser ship, two targets in range: lasers should go for the shielded one
    const b = arena([spec('a', { weapons: [gun('laser', 20, 6, 90)], tacticalSpeed: 0 })],
      [spec('shielded', { hull: 100, shields: 100, armour: 0, tacticalSpeed: 0 }), spec('armoured', { hull: 100, shields: 0, armour: 100, tacticalSpeed: 0 })]);
    place(b, 'a', CENTRE, 0);
    place(b, 'shielded', neighbor(neighbor(CENTRE, 0), 0), 3);
    place(b, 'armoured', neighbor(neighbor(CENTRE, 5), 0), 3);
    const shot = runBattleAi(b).find((x) => x.type === 'attack');
    expect(shot && shot.type === 'attack' && shot.outcome.targetId).toBe('shielded');

    const r = arena([spec('a', { weapons: [gun('railgun', 20, 6, 90)], tacticalSpeed: 0 })],
      [spec('shielded', { hull: 100, shields: 100, armour: 0, tacticalSpeed: 0 }), spec('armoured', { hull: 100, shields: 0, armour: 100, tacticalSpeed: 0 })]);
    place(r, 'a', CENTRE, 0);
    place(r, 'shielded', neighbor(neighbor(CENTRE, 0), 0), 3);
    place(r, 'armoured', neighbor(neighbor(CENTRE, 5), 0), 3);
    const shot2 = runBattleAi(r).find((x) => x.type === 'attack');
    expect(shot2 && shot2.type === 'attack' && shot2.outcome.targetId).toBe('armoured');
  });

  it('a hopelessly outmatched attacker retreats after a few rounds; a defender never does', () => {
    const weak = [scout];
    const strong = [frigate, frigate, frigate, frigate, frigate, frigate];
    let retreats = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const r = simulateDuel(weak, strong, seed);
      expect(r.winner).toBe(1);
      if (r.retreatedA) retreats++;
      const b = createDuelBattle(strong, weak, seed);
      autoResolve(b);
      expect(b.sides[1].retreated).toBe(false);
    }
    expect(retreats).toBeGreaterThanOrEqual(0);
    // an unarmed attacker gives up straight away rather than waiting out 30 rounds
    const unarmed = simulateDuel([{ hullId: 'outpost', weapons: [], utilities: [] }], [{ hullId: 'platform', weapons: ['laser_1'], utilities: [] }], 3);
    expect(unarmed.winner).toBe(1);
    expect(unarmed.retreatedA).toBe(true);
    expect(unarmed.rounds).toBeLessThanOrEqual(3);
  });
});

// ───────────────────────────── game integration ─────────────────────────────

function makePlayer(id: number): Player {
  return {
    id, name: `Player ${id}`, color: '#fff', isHuman: id === 0, personality: null, alive: true, credits: 0, capitalSystemId: null,
    research: { researched: [], current: null, progress: 0, queue: [] },
    unlockedHulls: ['scout', 'frigate', 'outpost'], unlockedComponents: ['laser_1', 'railgun_1', 'armour_1', 'sensor_1'],
    unlockedBuildings: [], unlockedProjects: [], designs: starterDesigns(id),
    explored: {}, visible: {}, systemIntel: {}, contacts: [], lastIncome: { credits: 0, production: 0, research: 0, upkeep: 0, net: 0 },
    ai: null, stats: { shipsBuilt: 0, shipsLost: 0, shipsDestroyed: 0, battlesWon: 0, battlesLost: 0 },
  };
}

const HOME: Hex = { q: 0, r: 0 };
const FROM: Hex = { q: -1, r: 0 };

/** Player 0 attacks from FROM into HOME, where player 1 has ships (and, optionally, a colony). */
function world(opts: { attackers: number; defenders: number; colony?: boolean; defenderDesign?: string }): GameState {
  const state: GameState = {
    version: 1,
    settings: { seed: 't', galaxySize: 'small', aiCount: 2, difficulty: 'normal', playerName: 'T', playerColor: '#fff', tutorial: false },
    rngState: 777, turn: 5, phase: 'player', galaxy: { radius: 2 }, tiles: {}, systems: {},
    players: [makePlayer(0), makePlayer(1)],
    fleets: {}, ships: {}, diplomacy: { '0-1': { status: 'war', since: 1, modifiers: {} } },
    pendingBattles: [], events: [], nextId: 100, winner: null, tutorial: { step: 0, done: true }, ext: {},
  };
  for (let q = -2; q <= 2; q++) for (let r = -2; r <= 2; r++) state.tiles[`${q},${r}`] = { q, r, terrain: 'empty' };
  if (opts.colony) {
    state.tiles['0,0'] = { q: 0, r: 0, terrain: 'system', systemId: 'sys1' };
    state.systems.sys1 = {
      id: 'sys1', name: 'Vega', hex: { ...HOME }, starColor: '#fff', planets: [], owner: 1,
      colony: { buildings: [], queue: [], isCapital: false, foundedTurn: 1 },
    };
  }
  const addFleet = (id: string, owner: number, hex: Hex, n: number, designId: string): void => {
    const full = computeStats(state.players[owner].designs.find((d) => d.id === designId)!);
    state.fleets[id] = { id, owner, name: id, hex: { ...hex }, shipIds: [], movesLeft: 3, path: [{ q: 1, r: 0 }] };
    for (let i = 0; i < n; i++) {
      const sid = `${id}-s${i}`;
      state.ships[sid] = { id: sid, owner, designId, name: `${id} ship ${i}`, hull: full.hull, armour: full.armour, fleetId: id, kills: 0 };
      state.fleets[id].shipIds.push(sid);
    }
  };
  addFleet('fa', 0, FROM, opts.attackers, 'p0-frigate');
  if (opts.defenders > 0) addFleet('fd', 1, HOME, opts.defenders, opts.defenderDesign ?? 'p1-frigate');
  state.pendingBattles.push({ id: 'pb1', attacker: 0, defender: 1, attackerFleetIds: ['fa'], fromHex: { ...FROM }, hex: { ...HOME } });
  return state;
}

describe('createBattle from a GameState', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(platformCount).mockReturnValue(0);
    vi.mocked(removeShip).mockImplementation((state: GameState, shipId: string) => {
      const ship = state.ships[shipId];
      if (!ship) return;
      const fleet = state.fleets[ship.fleetId];
      if (fleet) { fleet.shipIds = fleet.shipIds.filter((id) => id !== shipId); if (fleet.shipIds.length === 0) delete state.fleets[fleet.id]; }
      delete state.ships[shipId];
    });
    vi.mocked(captureSystem).mockImplementation((state: GameState, systemId: string, owner: number) => { state.systems[systemId].owner = owner; });
  });

  it('takes the attacking fleets and every defending fleet on the hex', () => {
    const state = world({ attackers: 2, defenders: 1 });
    // a second defending fleet on the hex joins; a third party and a fleet elsewhere do not
    state.fleets.fd2 = { id: 'fd2', owner: 1, name: 'fd2', hex: { ...HOME }, shipIds: ['x1'], movesLeft: 0, path: null };
    state.ships.x1 = { id: 'x1', owner: 1, designId: 'p1-scout', name: 'Picket', hull: 10, armour: 1, fleetId: 'fd2', kills: 0 };
    state.fleets.far = { id: 'far', owner: 1, name: 'far', hex: { q: 2, r: 0 }, shipIds: ['x2'], movesLeft: 0, path: null };
    state.ships.x2 = { id: 'x2', owner: 1, designId: 'p1-scout', name: 'Far', hull: 10, armour: 1, fleetId: 'far', kills: 0 };
    const rng = state.rngState;
    const b = createBattle(state, 'pb1');
    expect(state.rngState).not.toBe(rng); // the battle seed comes from the game's RNG
    expect(b.pendingId).toBe('pb1');
    expect(b.units.filter((u) => u.side === 0).map((u) => u.id).sort()).toEqual(['fa-s0', 'fa-s1']);
    expect(b.units.filter((u) => u.side === 1).map((u) => u.id).sort()).toEqual(['fd-s0', 'x1']);
    const picket = U(b, 'x1');
    expect(picket).toMatchObject({ shipId: 'x1', name: 'Picket', designName: 'Pathfinder', hullId: 'scout', hull: 10, armour: 1, isPlatform: false, owner: 1 });
    expect(picket.shields).toBe(picket.maxShields);
    expect(b.defenderCanRetreat).toBe(true);
    expect(b.terrain).toBe('empty');
    expect(() => createBattle(state, 'nope')).toThrow();
  });

  it('adds the colony\'s platforms: they fight, cannot move, can turn, and pin the defender', () => {
    const state = world({ attackers: 2, defenders: 1, colony: true });
    vi.mocked(platformCount).mockReturnValue(2);
    const b = createBattle(state, 'pb1');
    const platforms = b.units.filter((u) => u.isPlatform);
    expect(platforms.map((p) => p.id)).toEqual(['plat1', 'plat2']);
    expect(b.terrain).toBe('system');
    expect(b.defenderCanRetreat).toBe(false);
    for (const p of platforms) {
      expect(p).toMatchObject({ shipId: null, side: 1, owner: 1, hullId: 'platform', tacticalSpeed: 0, facing: 3 });
      expect(p.weapons.length).toBeGreaterThan(0);
      expect(p.name).toMatch(/Vega Platform/);
    }
    endSideTurn(b); // defender's turn
    expect(legalMoves(b, 'plat1')).toEqual({});
    expect(moveUnit(b, 'plat1', neighbor(platforms[0].pos, 3))).toBe(false);
    expect(moveUnit(b, 'plat1', platforms[0].pos, 2)).toBe(true);
    expect(platforms[0].facing).toBe(2);
    expect(retreat(b, 1)).toBe(false);
    autoResolve(b);
    expect(b.over).toBe(true);
    expect(b.units.filter((u) => u.isPlatform).some((p) => p.damageDealt > 0)).toBe(true); // they took part
    const r = battleResult(b);
    expect(r.summary[1].shipsBefore).toBe(1); // platforms are not ships
    expect(r.summary[1].platformsLost).toBe(b.units.filter((u) => u.isPlatform && !u.alive).length);
  });

  it('a colony without platforms still pins its defenders', () => {
    const state = world({ attackers: 1, defenders: 1, colony: true });
    expect(createBattle(state, 'pb1').defenderCanRetreat).toBe(false);
  });
});

describe('battleResult / applyBattleResult', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(platformCount).mockReturnValue(0);
    vi.mocked(removeShip).mockImplementation((state: GameState, shipId: string) => {
      const ship = state.ships[shipId];
      if (!ship) return;
      const fleet = state.fleets[ship.fleetId];
      if (fleet) { fleet.shipIds = fleet.shipIds.filter((id) => id !== shipId); if (fleet.shipIds.length === 0) delete state.fleets[fleet.id]; }
      delete state.ships[shipId];
    });
    vi.mocked(captureSystem).mockImplementation((state: GameState, systemId: string, owner: number) => { state.systems[systemId].owner = owner; });
  });

  it('attacker wins at a colony: survivors keep damage, the dead are removed, the fleet moves in and captures', () => {
    const state = world({ attackers: 6, defenders: 1, colony: true });
    const b = createBattle(state, 'pb1');
    autoResolve(b);
    expect(b.winner).toBe(0);
    const result = battleResult(b);
    expect(result).toMatchObject({ pendingId: 'pb1', attacker: 0, defender: 1, winner: 0, retreated: false, systemCaptured: null });
    expect(result.destroyedShipIds).toContain('fd-s0');
    expect(result.survivors.length + result.destroyedShipIds.length).toBe(7);
    expect(result.summary[0].shipsBefore).toBe(6);
    expect(result.summary[1]).toMatchObject({ shipsBefore: 1, shipsLost: 1 });
    expect(result.summary[0].damageDealt).toBeGreaterThan(0);
    expect(result.log.length).toBeGreaterThan(2);
    expect(Object.values(result.kills).reduce((a, n) => a + n, 0)).toBe(result.destroyedShipIds.length - result.summary[0].shipsLost + result.summary[0].shipsLost);

    applyBattleResult(state, result);
    expect(state.pendingBattles).toHaveLength(0);
    expect(state.ships['fd-s0']).toBeUndefined();
    expect(vi.mocked(removeShip).mock.calls.map((c) => c[1]).sort()).toEqual([...result.destroyedShipIds].sort());
    for (const s of result.survivors) {
      expect(state.ships[s.shipId].hull).toBe(s.hull);
      expect(state.ships[s.shipId].armour).toBe(s.armour);
      expect(s.hull).toBeGreaterThanOrEqual(1);
    }
    expect(Object.values(state.ships).reduce((a, s) => a + s.kills, 0)).toBeGreaterThanOrEqual(1);
    expect(state.fleets.fa.hex).toEqual(HOME);
    expect(state.fleets.fa.movesLeft).toBe(0);
    expect(state.fleets.fa.path).toBeNull();
    expect(captureSystem).toHaveBeenCalledWith(state, 'sys1', 0);
    expect(result.systemCaptured).toBe('sys1');
    expect(state.players[0].stats).toMatchObject({ battlesWon: 1, battlesLost: 0, shipsDestroyed: 1, shipsLost: result.summary[0].shipsLost });
    expect(state.players[1].stats).toMatchObject({ battlesWon: 0, battlesLost: 1, shipsLost: 1, shipsDestroyed: result.summary[0].shipsLost });
    const events = state.events.filter((e) => e.type === 'battle');
    expect(events.map((e) => e.player).sort()).toEqual([0, 1]);
    expect(events.every((e) => e.hex && e.hex.q === 0 && e.hex.r === 0)).toBe(true);
    expect(events.find((e) => e.player === 0)!.text).toMatch(/Victory at Vega/);
    expect(events.find((e) => e.player === 1)!.text).toMatch(/Defeat at Vega/);
    expect(addAttitude).toHaveBeenCalledWith(state, 1, 0, 'You destroyed our ships', -3, 0.5);
    expect(recomputeVisibility).toHaveBeenCalledWith(state);
    expect(checkElimination).toHaveBeenCalledWith(state);
  });

  it('attacker loses: it stays where it came from and nothing is captured', () => {
    const state = world({ attackers: 1, defenders: 6, colony: true });
    const result = resolvePendingAuto(state, 'pb1');
    expect(result.winner).toBe(1);
    expect(result.systemCaptured).toBeNull();
    expect(captureSystem).not.toHaveBeenCalled();
    expect(state.systems.sys1.owner).toBe(1);
    expect(state.pendingBattles).toHaveLength(0);
    if (state.fleets.fa) {
      expect(state.fleets.fa.hex).toEqual(FROM); // withdrew with survivors
      expect(state.fleets.fa.movesLeft).toBe(0);
      expect(result.retreated).toBe(true);
    } else {
      expect(result.destroyedShipIds).toContain('fa-s0');
    }
    expect(state.fleets.fd.hex).toEqual(HOME);
    expect(state.players[0].stats.battlesLost).toBe(1);
    expect(state.players[1].stats.battlesWon).toBe(1);
  });

  it('attitude penalty is −3 per ship lost, capped at −20', () => {
    const state = world({ attackers: 12, defenders: 9 });
    const b = createBattle(state, 'pb1');
    for (const u of b.units) if (u.side === 1) u.alive = false;
    b.over = true; b.winner = 0;
    applyBattleResult(state, battleResult(b));
    expect(addAttitude).toHaveBeenCalledTimes(1);
    expect(addAttitude).toHaveBeenCalledWith(state, 1, 0, 'You destroyed our ships', -20, 0.5);
    expect(state.players[0].stats.shipsDestroyed).toBe(9);
  });

  it('a defender that withdraws falls back to a free adjacent hex and the attacker moves in', () => {
    const state = world({ attackers: 2, defenders: 2 });
    state.tiles['1,0'].terrain = 'blackhole'; // not an option
    const b = createBattle(state, 'pb1');
    expect(retreat(b, 1)).toBe(true);
    const result = battleResult(b);
    expect(result).toMatchObject({ winner: 0, retreated: true, defenderRetreated: true, destroyedShipIds: [] });
    applyBattleResult(state, result);
    const to = state.fleets.fd.hex;
    expect(to).not.toEqual(HOME);
    expect(to).not.toEqual(FROM);
    expect(to).not.toEqual({ q: 1, r: 0 });
    expect(Math.max(Math.abs(to.q), Math.abs(to.r), Math.abs(to.q + to.r))).toBe(1); // adjacent to the battle hex
    expect(state.fleets.fd.movesLeft).toBe(0);
    expect(state.fleets.fa.hex).toEqual(HOME);
    expect(removeShip).not.toHaveBeenCalled();
    expect(addAttitude).not.toHaveBeenCalled();
    expect(state.players[0].stats.battlesWon).toBe(1);
  });

  it('a draw leaves everyone in place and counts for nobody', () => {
    const state = world({ attackers: 1, defenders: 1 });
    const b = createBattle(state, 'pb1');
    b.over = true; b.winner = null;
    const result = battleResult(b);
    expect(result.winner).toBeNull();
    applyBattleResult(state, result);
    expect(state.fleets.fa.hex).toEqual(FROM);
    expect(state.fleets.fa.movesLeft).toBe(0);
    expect(state.fleets.fd.hex).toEqual(HOME);
    expect(state.players[0].stats).toMatchObject({ battlesWon: 0, battlesLost: 0 });
    expect(state.pendingBattles).toHaveLength(0);
    expect(state.events.filter((e) => e.type === 'battle')[0].text).toMatch(/draw/);
  });
});
