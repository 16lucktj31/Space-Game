/**
 * Battle AI. Plays one side's whole turn through the SAME public engine calls a human uses
 * (moveUnit / attack / retreat), so auto-resolve and player-fought battles follow identical rules.
 *
 * How a unit decides (see actUnit):
 *  - Every enemy gets a priority weight: firepower per remaining hit point. Wounded, hard-hitting
 *    ships float to the top, so the whole side naturally focuses fire and finishes kills.
 *  - For every hex it could move to, the unit works out the expected damage of all its ready weapons
 *    against the best target from there — using the real attack maths, so counters are picked
 *    automatically: lasers favour shielded targets, railguns armoured ones, missiles targets without
 *    point defence, fighters big hulls without flak; flank and rear positions score higher because
 *    they really do more damage.
 *  - A position score keeps missile boats and carriers at the edge of their own range and pulls
 *    gun ships into close range; asteroid cover is liked, nebulae are liked by ships without
 *    shields and disliked by ships that rely on them.
 *  - It then either moves and fires, or fires first and uses its move to reposition (kiting).
 *  - Finally it turns its front toward where most enemy firepower is.
 */
import { distance } from '../hex';
import type { Hex } from '../types';
import {
  AI_RETREAT_RATIO, AI_RETREAT_ROUND, ARC_DAMAGE, ARC_SHIELD_BYPASS, COVER, DEATH_THRESHOLD, LONG_RANGE_PENALTY, MAX_HIT, MIN_HIT,
} from './constants';
import {
  arcFromPositions, attack, canRetreat, endSideTurn, evaluateShot, fighterSizeMultiplier, flakReduction, interceptChance,
  moveUnitPath, reachable, retreat, shieldsActive, splitDamage, terrainAt,
} from './engine';
import type { Arc, BattleAction, BattleState, BattleUnit, SideIndex } from './types';

const ARCS: Arc[] = ['front', 'flank', 'rear'];
const ARC_INDEX: Record<Arc, number> = { front: 0, flank: 1, rear: 2 };

const remainingHp = (u: BattleUnit): number => u.hull + u.armour + u.shields;
const firepower = (u: BattleUnit): number => u.weapons.reduce((a, w) => a + (w.damage * w.accuracy) / 100 / Math.max(1, w.cooldown), 0);

/** Fighting strength of a side: Σ sqrt(remaining health × firepower) over its living units. */
export function sideStrength(battle: BattleState, side: SideIndex): number {
  let s = 0;
  for (const u of battle.units) if (u.alive && u.side === side) s += Math.sqrt(remainingHp(u) * firepower(u));
  return s;
}

/** Only an attacking AI gives up: after a few rounds, when it is hopelessly outmatched (or cannot hurt anything). */
function shouldRetreat(battle: BattleState, side: SideIndex): boolean {
  if (side !== 0 || !canRetreat(battle, side)) return false;
  const mine = sideStrength(battle, 0);
  const theirs = sideStrength(battle, 1);
  if (theirs <= 0) return false;
  if (mine <= 0) return battle.round >= 2;
  return battle.round >= AI_RETREAT_ROUND && mine < theirs * AI_RETREAT_RATIO;
}

interface Foe {
  u: BattleUnit;
  weight: number;
  power: number;
  /** [weapon slot][arc] → average hit points removed by a hit (interception already taken off) */
  dmg: number[][];
  /** [weapon slot][arc] → hull damage of a hit, to spot kills */
  hullDmg: number[][];
  /** accuracy − evasion − cover per weapon slot (before range penalty and clamping) */
  baseHit: number[];
}

/** Priority of an enemy as a target: firepower per remaining hit point (kill the dangerous and the dying first). */
function targetWeight(e: BattleUnit): number {
  return 1 + Math.min(2, (3 * firepower(e)) / Math.max(1, remainingHp(e)));
}

function buildFoes(battle: BattleState, unit: BattleUnit, ready: number[]): Foe[] {
  const foes: Foe[] = [];
  for (const e of battle.units) {
    if (!e.alive || e.side === unit.side) continue;
    const cover = COVER[terrainAt(battle, e.pos) ?? 'open'];
    const works = shieldsActive(battle, e);
    const dmg: number[][] = [];
    const hullDmg: number[][] = [];
    const baseHit: number[] = [];
    for (const wi of ready) {
      const w = unit.weapons[wi];
      let base = w.damage;
      let through = 1;
      if (w.type === 'fighter') base *= fighterSizeMultiplier(e.size) * (1 - flakReduction(battle, e));
      if (w.type === 'missile') through = 1 - interceptChance(battle, e);
      const row: number[] = [];
      const hrow: number[] = [];
      for (const arc of ARCS) {
        const s = splitDamage(e, base * ARC_DAMAGE[arc], w.type, ARC_SHIELD_BYPASS[arc], works);
        row.push((s.shields + s.armour + s.hull) * through);
        hrow.push(s.hull * through);
      }
      dmg.push(row);
      hullDmg.push(hrow);
      baseHit.push(w.accuracy - e.evasion - cover);
    }
    foes.push({ u: e, weight: targetWeight(e), power: firepower(e), dmg, hullDmg, baseHit });
  }
  return foes;
}

/** Best "all ready guns on one target" value obtainable from `pos`. */
function attackValue(unit: BattleUnit, ready: number[], foes: Foe[], pos: Hex): number {
  let best = 0;
  for (const f of foes) {
    const d = distance(pos, f.u.pos);
    let sum = 0;
    let hull = 0;
    let arc = -1;
    for (let i = 0; i < ready.length; i++) {
      const w = unit.weapons[ready[i]];
      if (d > w.range) continue;
      if (arc < 0) arc = ARC_INDEX[arcFromPositions(f.u.pos, f.u.facing, pos)];
      let hit = f.baseHit[i] - (d > Math.ceil(w.range / 2) ? LONG_RANGE_PENALTY : 0);
      hit = hit < MIN_HIT ? MIN_HIT : hit > MAX_HIT ? MAX_HIT : hit;
      sum += (f.dmg[i][arc] * hit) / 100;
      hull += (f.hullDmg[i][arc] * hit) / 100;
    }
    if (sum <= 0) continue;
    let v = sum * f.weight;
    if (hull >= f.u.hull - DEATH_THRESHOLD) v *= 1.4; // probably a kill
    if (v > best) best = v;
  }
  return best;
}

interface Role { kiter: boolean; desired: number; scale: number; shieldReliant: boolean }

function roleOf(unit: BattleUnit): Role {
  let standoff = 0;
  let total = 0;
  let maxRange = 0;
  let sumDamage = 0;
  for (const w of unit.weapons) {
    const rate = w.damage / Math.max(1, w.cooldown);
    total += rate;
    sumDamage += w.damage;
    if (w.type === 'missile' || w.type === 'fighter') standoff += rate;
    if (w.range > maxRange) maxRange = w.range;
  }
  const kiter = total > 0 && standoff >= total * 0.5;
  return {
    kiter,
    desired: total <= 0 ? 99 : kiter ? maxRange : Math.max(1, Math.ceil(maxRange / 2)),
    scale: Math.max(4, sumDamage * 0.25),
    shieldReliant: unit.shields > 0.3 * (unit.hull + unit.armour + unit.shields),
  };
}

/** How good a hex is to stand on, attack opportunities aside. */
function positionValue(battle: BattleState, role: Role, foes: Foe[], pos: Hex): number {
  let near = 99;
  for (const f of foes) {
    const d = distance(pos, f.u.pos);
    if (d < near) near = d;
  }
  let v = 0;
  if (role.desired >= 99) v = role.scale * Math.min(near, 12); // unarmed: just keep away
  else if (role.kiter) v = near < role.desired ? -1.5 * role.scale * (role.desired - near) : -role.scale * (near - role.desired);
  else v = -0.6 * role.scale * Math.max(0, near - role.desired);
  const t = terrainAt(battle, pos);
  if (t === 'asteroid') v += 0.5 * role.scale;
  else if (t === 'nebula') v += (role.shieldReliant ? -0.6 : 0.3) * role.scale;
  return v;
}

/** Turn the unit's front toward the bulk of the enemy's firepower (closer enemies count more). */
function bestFacing(unit: BattleUnit, foes: Foe[]): number {
  let best = unit.facing;
  let bestScore = Infinity;
  for (let f = 0; f < 6; f++) {
    let exposure = 0;
    for (const foe of foes) {
      if (!foe.u.alive) continue;
      const arc = arcFromPositions(unit.pos, f, foe.u.pos);
      exposure += ((foe.power + 1) / (1 + distance(unit.pos, foe.u.pos))) * ARC_DAMAGE[arc];
    }
    // tiny bias toward keeping the current heading so idle units do not spin
    if (f === unit.facing) exposure -= 1e-6;
    if (exposure < bestScore) { bestScore = exposure; best = f; }
  }
  return best;
}

/**
 * Fire every ready weapon. Shots are chosen greedily: of all (weapon, target) pairs still available,
 * take the one whose weapon is being used most EFFICIENTLY (expected damage ÷ the weapon's nominal
 * damage, times the target's priority), fire it, and re-evaluate. So lasers strip a shield first and
 * the railguns then fire into the exposed armour, instead of wasting slugs on a full shield.
 */
function fireAll(battle: BattleState, unit: BattleUnit, actions: BattleAction[]): void {
  const left = unit.weapons.map((_, i) => i).filter((i) => unit.weapons[i].ready === 0 && !unit.firedWeapons.includes(i));
  while (left.length > 0 && !battle.over && unit.alive) {
    let bestSlot = -1;
    let bestId: string | null = null;
    let bestValue = 0;
    for (let li = 0; li < left.length; li++) {
      const w = unit.weapons[left[li]];
      for (const e of battle.units) {
        if (!e.alive || e.side === unit.side || distance(unit.pos, e.pos) > w.range) continue;
        const p = evaluateShot(battle, unit, w, e);
        if (p.expected <= 0) continue;
        let v = (p.expected / w.damage) * targetWeight(e);
        if (p.wouldKill) v *= 1.5;
        if (v > bestValue) { bestValue = v; bestSlot = li; bestId = e.id; }
      }
    }
    if (bestSlot < 0 || bestId === null) return; // nothing in range for any remaining weapon
    const wi = left[bestSlot];
    left.splice(bestSlot, 1);
    const outcome = attack(battle, unit.id, wi, bestId);
    if (outcome.result !== 'invalid') actions.push({ type: 'attack', outcome });
  }
}

function actUnit(battle: BattleState, unit: BattleUnit, actions: BattleAction[]): void {
  const ready: number[] = [];
  unit.weapons.forEach((w, i) => { if (w.ready === 0 && !unit.firedWeapons.includes(i)) ready.push(i); });
  const foes = buildFoes(battle, unit, ready);
  if (foes.length === 0) return;
  const role = roleOf(unit);

  const here = unit.pos;
  const hereAtk = attackValue(unit, ready, foes, here);
  const herePos = positionValue(battle, role, foes, here);
  let moveHex: Hex | null = null;        // plan A: move (maybe) then fire
  let bestA = hereAtk + herePos;
  let repositionHex: Hex | null = null;  // plan B: fire from here, then move to the best standing hex
  let bestPos = herePos;

  if (!unit.moved && unit.tacticalSpeed > 0) {
    const moves = reachable(battle, unit);
    for (let i = 1; i < moves.length; i++) {
      const h = moves[i].hex;
      const pos = positionValue(battle, role, foes, h) - 0.01 * moves[i].cost; // prefer short moves on ties
      const total = attackValue(unit, ready, foes, h) + pos;
      if (total > bestA + 1e-9) { bestA = total; moveHex = h; }
      if (pos > bestPos + 1e-9) { bestPos = pos; repositionHex = h; }
    }
  }

  const fireFirst = hereAtk > 0 && hereAtk + bestPos >= bestA;
  const doMove = (hex: Hex | null): void => {
    if (!hex) return;
    const path = moveUnitPath(battle, unit.id, hex);
    if (path) actions.push({ type: 'move', unitId: unit.id, path, facing: unit.facing });
  };

  if (fireFirst) {
    fireAll(battle, unit, actions);
    if (battle.over) return;
    doMove(repositionHex);
  } else {
    doMove(moveHex);
    fireAll(battle, unit, actions);
    if (battle.over) return;
  }

  // finish by presenting the front arc to the enemy
  const facing = bestFacing(unit, foes);
  if (facing !== unit.facing) {
    moveUnitPath(battle, unit.id, unit.pos, facing);
    const last = actions[actions.length - 1];
    if (last && last.type === 'move' && last.unitId === unit.id) last.facing = facing;
    else actions.push({ type: 'move', unitId: unit.id, path: [], facing });
  }
}

const reachOf = (u: BattleUnit): number => u.weapons.reduce((m, w) => Math.max(m, w.range), 0);

/**
 * Play the whole turn of the active side and return what happened, in order, for animation:
 *   {type:'move', unitId, path, facing}  path excludes the start hex; an empty path is a turn in place
 *   {type:'attack', outcome}
 *   {type:'retreat', side}
 * Does NOT call endSideTurn.
 */
export function runBattleAi(battle: BattleState): BattleAction[] {
  const actions: BattleAction[] = [];
  if (battle.over) return actions;
  const side = battle.activeSide;
  if (shouldRetreat(battle, side) && retreat(battle, side)) {
    actions.push({ type: 'retreat', side });
    return actions;
  }
  // short-ranged ships go first so they take the front and do not get boxed in by the ships behind them
  const mine = battle.units.filter((u) => u.alive && u.side === side).sort((a, b) => reachOf(a) - reachOf(b));
  for (const u of mine) {
    if (battle.over) break;
    if (u.alive) actUnit(battle, u, actions);
  }
  return actions;
}

/** Fight the battle to the end with the AI on both sides — the same engine and maths as a played battle. */
export function autoResolve(battle: BattleState): void {
  let guard = battle.maxRounds * 2 + 4;
  while (!battle.over && guard-- > 0) {
    runBattleAi(battle);
    if (!battle.over) endSideTurn(battle);
  }
  if (!battle.over) { battle.over = true; battle.winner = null; }
}
