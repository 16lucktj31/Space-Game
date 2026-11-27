/**
 * The tactical combat rules: movement, facing, attack maths, turn order, retreat.
 * Everything mutates the BattleState in place and draws random numbers only from battle.rngState,
 * so a battle is fully deterministic for a given seed and sequence of calls.
 *
 * ── TURN STRUCTURE ──────────────────────────────────────────────────────────────────────────
 * Round r: the attacker side (0) acts, endSideTurn, the defender side (1) acts, endSideTurn → round r+1.
 * (The attacker has the initiative; the balance sim shows the first-mover edge is small because the
 * side that moves first usually has to advance into the other side's guns.)
 * In its side's turn a unit may MOVE once (up to tacticalSpeed movement points) and FIRE each ready
 * weapon once, in any order (move-then-fire or fire-then-move). Turning in place is free.
 *
 * ── ATTACK MATHS ────────────────────────────────────────────────────────────────────────────
 *  1. range      distance(attacker, target) <= weapon.range, else the shot is illegal.
 *  2. intercept  missiles only: chance = 1 − (1−PD_INTERCEPT)^ownPD × (1−PD_AREA_INTERCEPT)^adjacentFriendlyPD,
 *                capped at PD_MAX_INTERCEPT. Rolled BEFORE the hit roll.
 *  3. hit        chance = accuracy − target evasion − cover(target's hex) − LONG_RANGE_PENALTY if
 *                distance > ceil(range / 2); clamped to 5–95 %.
 *  4. raw damage weapon.damage × arc multiplier (front 1 / flank 1.25 / rear 1.5)
 *                × fighter size modifier (×1.5 vs size ≥ 4, ×0.6 vs size ≤ 2)
 *                × (1 − flak reduction)   [fighters only: 1 − (1−0.35)^ownFlak × (1−0.175)^adjacentFlak, cap 85 %]
 *                × random spread 0.9–1.1.
 *  5. layers     a share of the raw damage (front 0 / flank 25 % / rear 50 %) skips the shields; the
 *                rest must chew through shields first. A unit inside a NEBULA hex has no working
 *                shields at all. Each layer applies the weapon's multiplier (designs.COUNTER_TABLE):
 *                the layer loses raw × multiplier; if that is more than the layer has, the layer is
 *                emptied and the UNUSED raw damage (raw − layer / multiplier) carries on to the next
 *                layer, where the next multiplier applies. Order: shields → armour → hull.
 *  6. death      hull below DEATH_THRESHOLD (0.5) = destroyed.
 */
import { COUNTER_TABLE } from '../designs';
import { DIRS, directionTo, distance, key } from '../hex';
import { chance, rand } from '../rng';
import type { Hex, HexKey, Id, WeaponType } from '../types';
import {
  AREA_DEFENCE_RANGE, ARC_DAMAGE, ARC_SHIELD_BYPASS, BATTLE_REPAIR_FACTOR, COVER, DAMAGE_SPREAD, DEATH_THRESHOLD,
  ENTER_COST, FIGHTER_BIG_BONUS, FIGHTER_BIG_SIZE, FIGHTER_SMALL_PENALTY, FIGHTER_SMALL_SIZE, FLAK_AREA_REDUCTION,
  FLAK_MAX_REDUCTION, FLAK_REDUCTION, LONG_RANGE_PENALTY, MAX_HIT, MIN_HIT, PD_AREA_INTERCEPT, PD_INTERCEPT,
  PD_MAX_INTERCEPT, RETREAT_HIT_CHANCE, RETREAT_HIT_DAMAGE,
} from './constants';
import type {
  Arc, AttackOutcome, AttackPreview, BattleState, BattleTerrain, BattleUnit, BattleWeapon, SideIndex,
} from './types';

// ───────────────────────────── small helpers ─────────────────────────────

export function unitById(battle: BattleState, id: Id): BattleUnit | undefined {
  const us = battle.units;
  for (let i = 0; i < us.length; i++) if (us[i].id === id) return us[i];
  return undefined;
}

export const livingUnits = (battle: BattleState, side?: SideIndex): BattleUnit[] =>
  battle.units.filter((u) => u.alive && (side === undefined || u.side === side));

export function unitAt(battle: BattleState, hex: Hex): BattleUnit | undefined {
  for (const u of battle.units) if (u.alive && u.pos.q === hex.q && u.pos.r === hex.r) return u;
  return undefined;
}

export const terrainAt = (battle: BattleState, hex: Hex): BattleTerrain | undefined =>
  battle.grid.cells[inIndexRange(hex.q, hex.r) ? keyAt(hex.q, hex.r) : key(hex)];

const round1 = (n: number): number => Math.round(n * 10) / 10;

// directionTo() uses trigonometry; battles ask for it constantly, so cache it per (dq, dr) offset.
const DIR_CACHE = new Int8Array(128 * 128).fill(-1);
/** Which of the six directions points most closely from `from` toward `to` (cached hex.directionTo). */
export function dirBetween(from: Hex, to: Hex): number {
  const dq = to.q - from.q;
  const dr = to.r - from.r;
  if (dq < -64 || dq > 63 || dr < -64 || dr > 63) return directionTo(from, to);
  const i = (dq + 64) * 128 + (dr + 64);
  let d = DIR_CACHE[i];
  if (d < 0) { d = directionTo({ q: 0, r: 0 }, { q: dq, r: dr }); DIR_CACHE[i] = d; }
  return d;
}

/**
 * The arc of a unit facing `targetFacing` at `targetPos` that a shot from `attackerPos` arrives in.
 * The direction from the target to the attacker is compared with the target's facing:
 * same direction or one sector either side → front; two sectors off → flank; directly behind → rear.
 */
export function arcFromPositions(targetPos: Hex, targetFacing: number, attackerPos: Hex): Arc {
  if (targetPos.q === attackerPos.q && targetPos.r === attackerPos.r) return 'front';
  const d = dirBetween(targetPos, attackerPos);
  let diff = Math.abs(d - targetFacing) % 6;
  if (diff > 3) diff = 6 - diff;
  return diff <= 1 ? 'front' : diff === 2 ? 'flank' : 'rear';
}

export const arcOf = (target: BattleUnit, attackerPos: Hex): Arc => arcFromPositions(target.pos, target.facing, attackerPos);

/** Hit chance in percent for the given numbers, clamped to 5–95. */
export function hitChance(accuracy: number, evasion: number, cover: number, dist: number, range: number): number {
  const longRange = dist > Math.ceil(range / 2) ? LONG_RANGE_PENALTY : 0;
  return Math.max(MIN_HIT, Math.min(MAX_HIT, accuracy - evasion - cover - longRange));
}

/** Sum of a stat over living friendly units within AREA_DEFENCE_RANGE of `unit` (not counting itself). */
function nearbyFriendly(battle: BattleState, unit: BattleUnit, stat: 'pointDefence' | 'flak'): number {
  let n = 0;
  for (const u of battle.units) {
    if (u === unit || !u.alive || u.side !== unit.side || u[stat] <= 0) continue;
    if (distance(u.pos, unit.pos) <= AREA_DEFENCE_RANGE) n += u[stat];
  }
  return n;
}

/** Chance (0–1) that a missile fired at `target` is shot down before it can roll to hit. */
export function interceptChance(battle: BattleState, target: BattleUnit): number {
  const area = nearbyFriendly(battle, target, 'pointDefence');
  if (target.pointDefence <= 0 && area <= 0) return 0;
  const through = Math.pow(1 - PD_INTERCEPT, target.pointDefence) * Math.pow(1 - PD_AREA_INTERCEPT, area);
  return Math.min(PD_MAX_INTERCEPT, 1 - through);
}

/** Share (0–1) of fighter damage removed by the flak protecting `target`. */
export function flakReduction(battle: BattleState, target: BattleUnit): number {
  const area = nearbyFriendly(battle, target, 'flak');
  if (target.flak <= 0 && area <= 0) return 0;
  const through = Math.pow(1 - FLAK_REDUCTION, target.flak) * Math.pow(1 - FLAK_AREA_REDUCTION, area);
  return Math.min(FLAK_MAX_REDUCTION, 1 - through);
}

/** Fighter damage multiplier against a hull of this size. */
export const fighterSizeMultiplier = (size: number): number =>
  size >= FIGHTER_BIG_SIZE ? FIGHTER_BIG_BONUS : size <= FIGHTER_SMALL_SIZE ? FIGHTER_SMALL_PENALTY : 1;

/** Shields do nothing while the unit sits in a nebula hex. */
export const shieldsActive = (battle: BattleState, unit: BattleUnit): boolean => terrainAt(battle, unit.pos) !== 'nebula';

/**
 * Split `raw` damage of a weapon type across a target's layers WITHOUT changing the target.
 * `bypass` = share of the raw damage that skips the shield layer (flank / rear hits).
 * Returns the hit points each layer would lose. See the header comment, step 5.
 */
export function splitDamage(
  layers: { shields: number; armour: number; hull: number },
  raw: number, type: WeaponType, bypass: number, shieldsWork: boolean,
): { shields: number; armour: number; hull: number } {
  const mult = COUNTER_TABLE[type];
  const direct = raw * bypass;        // goes straight to armour
  let shielded = raw - direct;        // has to get through the shields first
  let sh = 0;
  if (shieldsWork && layers.shields > 0 && shielded > 0) {
    const potential = shielded * mult.shields;
    if (potential <= layers.shields) { sh = potential; shielded = 0; }
    else { sh = layers.shields; shielded -= layers.shields / mult.shields; }
  }
  let rest = shielded + direct;
  let ar = 0;
  if (layers.armour > 0 && rest > 0) {
    const potential = rest * mult.armour;
    if (potential <= layers.armour) { ar = potential; rest = 0; }
    else { ar = layers.armour; rest -= layers.armour / mult.armour; }
  }
  const hu = rest > 0 ? Math.min(layers.hull, rest * mult.hull) : 0;
  return { shields: sh, armour: ar, hull: hu };
}

// ───────────────────────────── movement ─────────────────────────────

// Move search works on integer hex indices (string keys are only built for the hexes that end up in
// the answer); the scratch arrays are module-level and reused, results are copied out before returning.
const OFF = 32;
const SPAN = 64;
const hexIndex = (q: number, r: number): number => (q + OFF) * SPAN + (r + OFF);
const inIndexRange = (q: number, r: number): boolean => q >= -OFF && q < OFF && r >= -OFF && r < OFF;
const KEY_TABLE: string[] = [];
function keyAt(q: number, r: number): HexKey {
  const i = hexIndex(q, r);
  return KEY_TABLE[i] ?? (KEY_TABLE[i] = `${q},${r}`);
}
const DIR_Q = DIRS.map((d) => d.q);
const DIR_R = DIRS.map((d) => d.r);
const S_COST = new Int16Array(SPAN * SPAN).fill(-1);
const S_PREV = new Int16Array(SPAN * SPAN).fill(-1);
const S_BLOCKED = new Uint8Array(SPAN * SPAN);

/** One reachable hex of a move search. `prev` = index (into the same list) of the hex it is entered from, −1 for the start. */
export interface Reachable { hex: Hex; cost: number; prev: number }

/**
 * Cheapest movement cost to every hex the unit can reach with its speed. Entry 0 is its own hex (cost 0).
 * Ignores whose turn it is and whether the unit has already moved.
 */
export function reachable(battle: BattleState, unit: BattleUnit): Reachable[] {
  const out: Reachable[] = [{ hex: { q: unit.pos.q, r: unit.pos.r }, cost: 0, prev: -1 }];
  const budget = unit.tacticalSpeed;
  if (budget <= 0 || !inIndexRange(unit.pos.q, unit.pos.r)) return out;
  const cells = battle.grid.cells;
  const blockedIdx: number[] = [];
  for (const u of battle.units) {
    if (!u.alive || u === unit || !inIndexRange(u.pos.q, u.pos.r)) continue;
    const i = hexIndex(u.pos.q, u.pos.r);
    S_BLOCKED[i] = 1;
    blockedIdx.push(i);
  }
  // S_COST holds the best cost per hex, S_PREV the position in `out` of the entry with that cost.
  // Costs are small integers, so a bucket queue is all Dijkstra needs.
  const touched: number[] = [hexIndex(unit.pos.q, unit.pos.r)];
  S_COST[touched[0]] = 0;
  S_PREV[touched[0]] = 0;
  const buckets: number[][] = [];
  for (let i = 0; i <= budget; i++) buckets.push([]);
  buckets[0].push(0);
  for (let c = 0; c < budget; c++) {
    const bucket = buckets[c];
    for (let bi = 0; bi < bucket.length; bi++) {
      const oi = bucket[bi];
      const node = out[oi];
      if (node.cost !== c || S_PREV[hexIndex(node.hex.q, node.hex.r)] !== oi) continue; // superseded entry
      for (let d = 0; d < 6; d++) {
        const q = node.hex.q + DIR_Q[d];
        const r = node.hex.r + DIR_R[d];
        if (!inIndexRange(q, r)) continue;
        const ni = hexIndex(q, r);
        if (S_BLOCKED[ni]) continue;
        const old = S_COST[ni];
        if (old >= 0 && old <= c + 1) continue; // cannot be improved (every step costs at least 1)
        const t = cells[keyAt(q, r)];
        if (t === undefined) continue;
        const nc = c + ENTER_COST[t];
        if (nc > budget || (old >= 0 && old <= nc)) continue;
        if (old < 0) touched.push(ni);
        S_COST[ni] = nc;
        S_PREV[ni] = out.length;
        buckets[nc].push(out.length);
        out.push({ hex: { q, r }, cost: nc, prev: oi });
      }
    }
  }
  // keep only the best entry per hex, re-pointing `prev` links, and reset the scratch arrays
  const remap = new Int16Array(out.length).fill(-1);
  const result: Reachable[] = [];
  for (let i = 0; i < out.length; i++) {
    if (S_PREV[hexIndex(out[i].hex.q, out[i].hex.r)] !== i) continue;
    remap[i] = result.length;
    result.push(out[i]);
  }
  for (const n of result) if (n.prev >= 0) n.prev = remap[n.prev];
  for (const i of touched) { S_COST[i] = -1; S_PREV[i] = -1; }
  for (const i of blockedIdx) S_BLOCKED[i] = 0;
  return result;
}

function canAct(battle: BattleState, unit: BattleUnit | undefined): unit is BattleUnit {
  return !!unit && !battle.over && unit.alive && unit.side === battle.activeSide;
}

/**
 * Hexes this unit can move to right now → movement cost. Empty when it is not the unit's turn,
 * it has already moved, or it cannot move (platforms). Does not include the unit's own hex.
 * Rules: tacticalSpeed movement points; entering open/nebula costs 1, asteroid/debris 2;
 * hexes holding a living unit (friend or foe) cannot be entered or passed through.
 */
export function legalMoves(battle: BattleState, unitId: Id): Record<HexKey, number> {
  const unit = unitById(battle, unitId);
  const out: Record<HexKey, number> = {};
  if (!canAct(battle, unit) || unit.moved || unit.tacticalSpeed <= 0) return out;
  const list = reachable(battle, unit);
  for (let i = 1; i < list.length; i++) out[keyAt(list[i].hex.q, list[i].hex.r)] = list[i].cost;
  return out;
}

function pathTo(list: Reachable[], hex: Hex): Hex[] | null {
  let i = -1;
  for (let j = 1; j < list.length; j++) if (list[j].hex.q === hex.q && list[j].hex.r === hex.r) { i = j; break; }
  if (i < 0) return null;
  const path: Hex[] = [];
  while (i > 0) { path.push({ q: list[i].hex.q, r: list[i].hex.r }); i = list[i].prev; }
  return path.reverse();
}

/** The hexes the unit would pass through moving to `hex` (excluding its start, including `hex`), or null if not a legal move. */
export function movePath(battle: BattleState, unitId: Id, hex: Hex): Hex[] | null {
  const unit = unitById(battle, unitId);
  if (!canAct(battle, unit) || unit.moved || unit.tacticalSpeed <= 0) return null;
  return pathTo(reachable(battle, unit), hex);
}

/**
 * Move a unit and return the path taken (null if illegal). See moveUnit.
 */
export function moveUnitPath(battle: BattleState, unitId: Id, hex: Hex, facing?: number): Hex[] | null {
  const unit = unitById(battle, unitId);
  if (!canAct(battle, unit)) return null;
  if (facing !== undefined && (!Number.isInteger(facing) || facing < 0 || facing > 5)) return null;
  if (hex.q === unit.pos.q && hex.r === unit.pos.r) {
    // free turn in place
    if (facing === undefined) return null;
    unit.facing = facing;
    return [];
  }
  if (unit.moved || unit.tacticalSpeed <= 0) return null;
  const path = pathTo(reachable(battle, unit), hex);
  if (!path) return null;
  const before = path.length >= 2 ? path[path.length - 2] : unit.pos;
  unit.facing = facing ?? dirBetween(before, hex);
  unit.pos = { q: hex.q, r: hex.r };
  unit.moved = true;
  return path;
}

/**
 * Move a unit of the active side to `hex` (must be in legalMoves) — one move per turn.
 * Afterwards it faces the direction of its last step, unless `facing` (0–5) is given.
 * Calling it with the unit's OWN hex and a facing turns the unit in place; that is free, does not
 * use up the move and is allowed any number of times (also for platforms, also after moving).
 */
export function moveUnit(battle: BattleState, unitId: Id, hex: Hex, facing?: number): boolean {
  return moveUnitPath(battle, unitId, hex, facing) !== null;
}

// ───────────────────────────── attacks ─────────────────────────────

const TYPE_LABEL: Record<WeaponType, string> = { laser: 'Lasers', railgun: 'Railguns', missile: 'Missiles', fighter: 'Fighters' };
const pct = (n: number): string => `${Math.round(n * 100)}%`;

function fireProblem(battle: BattleState, attacker: BattleUnit | undefined, w: BattleWeapon | undefined, weaponIndex: number, target: BattleUnit | undefined): string | null {
  if (battle.over) return 'The battle is over';
  if (!attacker || !attacker.alive) return 'No such attacker';
  if (!target || !target.alive) return 'No such target';
  if (!w) return 'No such weapon';
  if (attacker.side !== battle.activeSide) return 'Not this side\'s turn';
  if (attacker.side === target.side) return 'Cannot fire on friendly units';
  if (attacker.firedWeapons.includes(weaponIndex)) return 'Already fired this turn';
  if (w.ready > 0) return `Reloading (${w.ready} turn${w.ready === 1 ? '' : 's'})`;
  if (distance(attacker.pos, target.pos) > w.range) return 'Out of range';
  return null;
}

/** Everything about a shot that does not depend on dice. */
interface Shot {
  dist: number;
  arc: Arc;
  hit: number;        // percent
  intercept: number;  // 0–1
  raw: number;        // mean raw damage (before the random spread)
  bypass: number;
  shieldsWork: boolean;
}

function computeShot(battle: BattleState, attacker: BattleUnit, w: BattleWeapon, target: BattleUnit): Shot {
  const dist = distance(attacker.pos, target.pos);
  const arc = arcOf(target, attacker.pos);
  const cover = COVER[terrainAt(battle, target.pos) ?? 'open'];
  let raw = w.damage * ARC_DAMAGE[arc];
  if (w.type === 'fighter') raw *= fighterSizeMultiplier(target.size) * (1 - flakReduction(battle, target));
  return {
    dist, arc,
    hit: hitChance(w.accuracy, target.evasion, cover, dist, w.range),
    intercept: w.type === 'missile' ? interceptChance(battle, target) : 0,
    raw,
    bypass: ARC_SHIELD_BYPASS[arc],
    shieldsWork: shieldsActive(battle, target),
  };
}

/**
 * Lean version of previewAttack for the battle AI: average damage of firing weapon `w` of `attacker`
 * at `target` from where they stand (range is NOT checked), and whether an average hit would kill.
 */
export function evaluateShot(battle: BattleState, attacker: BattleUnit, w: BattleWeapon, target: BattleUnit): { expected: number; wouldKill: boolean } {
  const shot = computeShot(battle, attacker, w, target);
  const split = splitDamage(target, shot.raw, w.type, shot.bypass, shot.shieldsWork);
  return {
    expected: (split.shields + split.armour + split.hull) * (shot.hit / 100) * (1 - shot.intercept),
    wouldKill: target.hull - split.hull < DEATH_THRESHOLD,
  };
}

/**
 * What would happen if this weapon fired at this target now — nothing is changed and no dice are
 * rolled. `expectedDamage` is the average hit points removed per shot (hit and interception included).
 * It is also returned (with canFire false and a reason) for shots that are not currently legal, so
 * the UI can show "out of range" previews.
 */
export function previewAttack(battle: BattleState, attackerId: Id, weaponIndex: number, targetId: Id): AttackPreview {
  const attacker = unitById(battle, attackerId);
  const target = unitById(battle, targetId);
  const w = attacker?.weapons[weaponIndex];
  const reason = fireProblem(battle, attacker, w, weaponIndex, target);
  if (!attacker || !target || !w) {
    return {
      inRange: false, canFire: false, reason, distance: 0, hitChance: 0, interceptChance: 0, arc: 'front',
      expectedDamage: 0, breakdown: { shields: 0, armour: 0, hull: 0 }, wouldKill: false, notes: [],
    };
  }
  const shot = computeShot(battle, attacker, w, target);
  const split = splitDamage(target, shot.raw, w.type, shot.bypass, shot.shieldsWork);
  const total = split.shields + split.armour + split.hull;

  const notes: string[] = [];
  if (shot.arc === 'flank') notes.push('Flank attack +25% damage, 25% skips shields');
  else if (shot.arc === 'rear') notes.push('Rear attack +50% damage, 50% skips shields');
  else notes.push('Frontal attack: full shields apply');
  const label = TYPE_LABEL[w.type];
  const mult = COUNTER_TABLE[w.type];
  if (!shot.shieldsWork && target.maxShields > 0) notes.push('Target is in a nebula: its shields are offline');
  if (mult.shields !== 1 && shot.shieldsWork && target.shields > 0) notes.push(`${label} ×${mult.shields} vs shields`);
  if (mult.armour !== 1 && target.armour > 0) notes.push(`${label} ×${mult.armour} vs armour`);
  if (w.type === 'missile') {
    if (shot.intercept > 0) notes.push(`Point defence: ${pct(shot.intercept)} chance the missile is shot down`);
    else notes.push('Target has no point defence cover');
  }
  if (w.type === 'fighter') {
    const sm = fighterSizeMultiplier(target.size);
    if (sm > 1) notes.push(`Fighters ×${sm} vs big hulls`);
    else if (sm < 1) notes.push(`Fighters ×${sm} vs small hulls`);
    const fr = flakReduction(battle, target);
    if (fr > 0) notes.push(`Flak removes ${pct(fr)} of fighter damage`);
    else notes.push('Target has no flak cover');
  }
  const terrain = terrainAt(battle, target.pos) ?? 'open';
  if (terrain === 'asteroid') notes.push(`Target in asteroid cover −${COVER.asteroid}`);
  else if (terrain === 'nebula') notes.push(`Target hidden in nebula −${COVER.nebula}`);
  if (shot.dist > Math.ceil(w.range / 2) && shot.dist <= w.range) notes.push(`Long range −${LONG_RANGE_PENALTY}`);
  if (target.evasion > 0) notes.push(`Target evasion −${target.evasion}`);
  if (shot.dist > w.range) notes.push(`Out of range (${shot.dist} > ${w.range})`);

  return {
    inRange: shot.dist <= w.range,
    canFire: reason === null,
    reason,
    distance: shot.dist,
    hitChance: shot.hit,
    interceptChance: shot.intercept,
    arc: shot.arc,
    expectedDamage: total * (shot.hit / 100) * (1 - shot.intercept),
    breakdown: split,
    wouldKill: target.hull - split.hull < DEATH_THRESHOLD,
    notes,
  };
}

function finishIfDecided(battle: BattleState): void {
  if (battle.over) return;
  const alive: [number, number] = [0, 0];
  for (const u of battle.units) if (u.alive) alive[u.side] += 1;
  const lost0 = alive[0] === 0 || battle.sides[0].retreated;
  const lost1 = alive[1] === 0 || battle.sides[1].retreated;
  if (!lost0 && !lost1) return;
  battle.over = true;
  battle.winner = lost0 && lost1 ? null : lost0 ? 1 : 0;
  if (battle.winner === null) battle.log.push('Both sides are gone — the battle is a draw.');
  else battle.log.push(`${battle.winner === 0 ? 'The attacker' : 'The defender'} wins the battle.`);
}

/** Internal: called by setup once the units are placed, so an empty side loses at once. */
export function checkBattleEnd(battle: BattleState): void { finishIfDecided(battle); }

/**
 * Fire one weapon. Rolls interception (missiles), then to-hit, then the damage spread, applies the
 * damage and appends a line to battle.log. An illegal shot returns result 'invalid' and changes nothing
 * (and uses no random numbers) — check previewAttack(...).canFire first.
 */
export function attack(battle: BattleState, attackerId: Id, weaponIndex: number, targetId: Id): AttackOutcome {
  const attacker = unitById(battle, attackerId);
  const target = unitById(battle, targetId);
  const w = attacker?.weapons[weaponIndex];
  const reason = fireProblem(battle, attacker, w, weaponIndex, target);
  const outcome: AttackOutcome = {
    attackerId, targetId, weaponIndex,
    weaponName: w?.name ?? '', weaponType: w?.type ?? 'laser',
    result: 'invalid', arc: 'front', hitChance: 0, interceptChance: 0,
    damage: { shields: 0, armour: 0, hull: 0 }, totalDamage: 0, shieldsDown: false, destroyed: false,
    from: attacker ? { ...attacker.pos } : { q: 0, r: 0 }, to: target ? { ...target.pos } : { q: 0, r: 0 },
  };
  if (reason !== null || !attacker || !target || !w) {
    outcome.reason = reason ?? 'Illegal attack';
    return outcome;
  }

  const shot = computeShot(battle, attacker, w, target);
  outcome.arc = shot.arc;
  outcome.hitChance = shot.hit;
  outcome.interceptChance = shot.intercept;
  w.ready = w.cooldown;
  attacker.firedWeapons.push(weaponIndex);
  const head = `R${battle.round} · ${attacker.name} fires ${w.name} at ${target.name}`;

  if (shot.intercept > 0 && chance(battle, shot.intercept)) {
    outcome.result = 'intercepted';
    battle.log.push(`${head}: shot down by point defence.`);
    return outcome;
  }
  if (!chance(battle, shot.hit / 100)) {
    outcome.result = 'miss';
    battle.log.push(`${head}: miss.`);
    return outcome;
  }

  const spread = 1 - DAMAGE_SPREAD + 2 * DAMAGE_SPREAD * rand(battle);
  const split = splitDamage(target, shot.raw * spread, w.type, shot.bypass, shot.shieldsWork);
  const hadShields = target.shields > 0;
  target.shields = Math.max(0, target.shields - split.shields);
  target.armour = Math.max(0, target.armour - split.armour);
  target.hull = Math.max(0, target.hull - split.hull);
  if (target.shields < 1e-9) target.shields = 0;
  if (target.armour < 1e-9) target.armour = 0;
  const total = split.shields + split.armour + split.hull;
  attacker.damageDealt += total;
  outcome.result = 'hit';
  outcome.damage = { shields: round1(split.shields), armour: round1(split.armour), hull: round1(split.hull) };
  outcome.totalDamage = round1(total);
  outcome.shieldsDown = hadShields && target.shields === 0;

  const parts: string[] = [];
  if (split.shields > 0) parts.push(`${Math.round(split.shields)} shields`);
  if (split.armour > 0) parts.push(`${Math.round(split.armour)} armour`);
  if (split.hull > 0) parts.push(`${Math.round(split.hull)} hull`);
  let line = `${head}${shot.arc === 'front' ? '' : ` (${shot.arc})`}: hit for ${Math.round(total)}${parts.length ? ` (${parts.join(', ')})` : ''}.`;
  if (target.hull < DEATH_THRESHOLD) {
    target.hull = 0;
    target.alive = false;
    attacker.kills += 1;
    outcome.destroyed = true;
    line += ` ${target.name} is destroyed!`;
  } else if (outcome.shieldsDown) {
    line += ` ${target.name}'s shields are down.`;
  }
  battle.log.push(line);
  if (outcome.destroyed) finishIfDecided(battle);
  return outcome;
}

// ───────────────────────────── turn order / end ─────────────────────────────

/**
 * End the active side's turn: its weapons tick one turn closer to ready and its units get their
 * move back for next time. After the DEFENDER's turn the round ends: repair drones heal
 * (repair × BATTLE_REPAIR_FACTOR × (max hull + max armour), hull first, then armour), the round
 * counter goes up, and the battle is a draw once more than `maxRounds` rounds have been played.
 */
export function endSideTurn(battle: BattleState): void {
  if (battle.over) return;
  const side = battle.activeSide;
  for (const u of battle.units) {
    if (u.side !== side) continue;
    u.moved = false;
    u.firedWeapons = [];
    for (const w of u.weapons) if (w.ready > 0) w.ready -= 1;
  }
  if (side === 1) {
    for (const u of battle.units) {
      if (!u.alive || u.repair <= 0) continue;
      let heal = u.repair * BATTLE_REPAIR_FACTOR * (u.maxHull + u.maxArmour);
      const h = Math.min(heal, u.maxHull - u.hull);
      u.hull += h;
      heal -= h;
      u.armour = Math.min(u.maxArmour, u.armour + heal);
    }
    battle.round += 1;
    if (battle.round > battle.maxRounds) {
      battle.round = battle.maxRounds;
      battle.over = true;
      battle.winner = null;
      battle.log.push(`No decision after ${battle.maxRounds} rounds — the fleets disengage. Draw.`);
      return;
    }
  }
  battle.activeSide = side === 0 ? 1 : 0;
}

/** Can this side withdraw? Attackers always; defenders only when not tied to a colony or platforms. */
export function canRetreat(battle: BattleState, side: SideIndex): boolean {
  if (battle.over || battle.sides[side].retreated) return false;
  if (side === 1 && !battle.defenderCanRetreat) return false;
  return battle.units.some((u) => u.alive && u.side === side);
}

/**
 * Withdraw a side from the battle; the other side wins. Running has a price: every withdrawing ship
 * has a RETREAT_HIT_CHANCE (25%) chance to be caught by a parting shot for RETREAT_HIT_DAMAGE (20%)
 * of its max hull — never fatal (hull stays at 1 or more). Returns false if the side may not retreat.
 */
export function retreat(battle: BattleState, side: SideIndex): boolean {
  if (!canRetreat(battle, side)) return false;
  const who = side === 0 ? 'The attacker' : 'The defender';
  battle.log.push(`R${battle.round} · ${who} sounds the retreat.`);
  for (const u of battle.units) {
    if (!u.alive || u.side !== side || u.isPlatform) continue;
    if (chance(battle, RETREAT_HIT_CHANCE)) {
      const dmg = Math.min(u.hull - 1, u.maxHull * RETREAT_HIT_DAMAGE);
      if (dmg > 0) {
        u.hull -= dmg;
        battle.log.push(`${u.name} is hit while disengaging (${Math.round(dmg)} hull).`);
      }
    }
  }
  battle.sides[side].retreated = true;
  finishIfDecided(battle);
  return true;
}

export const isOver = (battle: BattleState): boolean => battle.over;
