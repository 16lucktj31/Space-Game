/** Building a BattleState: the battlefield, its terrain, and where everyone starts. */
import { computeStats, platformDesign, shipStats } from '../designs';
import { ASTEROID_DEFENCE_BONUS, MAX_BATTLE_ROUNDS } from '../data/rules';
import { platformCount } from '../economy';
import { hexesInRange, key, keyOf } from '../hex';
import { chance, rand, randInt } from '../rng';
import { fleetsAt, getDesign, systemAt, tileAt } from '../state';
import type { GameState, Hex, HexKey, Id, Terrain } from '../types';
import { GRID_COLS, GRID_ROWS } from './constants';
import { checkBattleEnd } from './engine';
import type { BattleGrid, BattleSetup, BattleState, BattleTerrain, BattleUnit, SideIndex, UnitSpec } from './types';

/**
 * Battle grid layout: GRID_COLS × GRID_ROWS pointy-top hexes in "odd-row offset" arrangement
 * (every second row is shifted half a hex to the right), stored in axial coordinates so all of
 * hex.ts works on it. Column 0 is the west edge (attackers), the last column the east edge (defenders).
 */
export const gridHex = (col: number, row: number): Hex => ({ q: col - Math.floor(row / 2), r: row });
export const hexToCell = (h: Hex): { col: number; row: number } => ({ col: h.q + Math.floor(h.r / 2), row: h.r });

/** Rows in the order units are placed: centre first, then alternating outward. */
function rowOrder(rows: number): number[] {
  const mid = Math.floor(rows / 2);
  const out = [mid];
  for (let d = 1; out.length < rows; d++) {
    if (mid - d >= 0) out.push(mid - d);
    if (mid + d < rows) out.push(mid + d);
  }
  return out;
}

function makeUnit(spec: UnitSpec, side: SideIndex, owner: number, pos: Hex, evasionBonus: number): BattleUnit {
  const s = spec.stats;
  const hull = Math.max(1, Math.min(s.hull, spec.hull ?? s.hull));
  const armour = Math.max(0, Math.min(s.armour, spec.armour ?? s.armour));
  return {
    id: spec.id, shipId: spec.shipId, side, owner, name: spec.name, designName: spec.designName,
    hullId: s.hullId, size: s.size, pos, facing: side === 0 ? 0 : 3,
    hull, armour, shields: s.shields, maxHull: s.hull, maxArmour: s.armour, maxShields: s.shields,
    tacticalSpeed: spec.isPlatform ? 0 : s.tacticalSpeed,
    evasion: s.evasion + evasionBonus, pointDefence: s.pointDefence, flak: s.flak, repair: s.repair,
    weapons: s.weapons.map((w) => ({
      componentId: w.componentId, name: w.name, type: w.type, damage: w.damage, range: w.range,
      accuracy: w.accuracy, cooldown: w.cooldown, ready: 0,
    })),
    moved: false, firedWeapons: [], alive: true, isPlatform: !!spec.isPlatform, damageDealt: 0, kills: 0,
  };
}

/** Longest weapon range (unarmed ships sort to the very back). */
const reach = (spec: UnitSpec): number => spec.stats.weapons.reduce((m, w) => Math.max(m, w.range), 0) || 99;

/**
 * Deployment: attackers on the west edge facing east, defenders on the east edge facing west.
 * Short-ranged ships take the forward column, long-ranged and unarmed ships the column behind;
 * very large fleets spill into further columns. Platforms sit forward of the defending fleet.
 */
function deploy(battle: BattleState, setup: BattleSetup, evasionBonus: number): void {
  const rows = rowOrder(battle.grid.rows);
  const taken: Record<HexKey, 1> = {};
  const place = (specs: UnitSpec[], side: SideIndex, owner: number, cols: number[], bonus: number, rowStep = 1): void => {
    const slots: Hex[] = [];
    for (const c of cols) for (let i = 0; i < rows.length; i += rowStep) slots.push(gridHex(c, rows[i]));
    // anything that still does not fit goes on any free hex, scanning from the side's own edge
    for (let c = 0; c < battle.grid.cols; c++) for (const r of rows) slots.push(gridHex(side === 0 ? c : battle.grid.cols - 1 - c, r));
    let si = 0;
    for (const spec of specs) {
      while (si < slots.length && taken[key(slots[si])]) si++;
      if (si >= slots.length) break; // battlefield full: the rest sit this one out
      const pos = slots[si];
      taken[key(pos)] = 1;
      battle.units.push(makeUnit(spec, side, owner, pos, bonus));
    }
  };
  const last = battle.grid.cols - 1;
  const byReach = (a: UnitSpec, b: UnitSpec): number => reach(a) - reach(b);
  const platforms = setup.defender.units.filter((u) => u.isPlatform);
  const defShips = setup.defender.units.filter((u) => !u.isPlatform).sort(byReach);
  const attShips = [...setup.attacker.units].sort(byReach);
  // How far apart the fleets meet varies a little from battle to battle (each side starts 0 or 1 column
  // in from its edge). Who gets the first full volley depends on that distance, so randomising it keeps
  // either side from owning a built-in tempo advantage.
  const a = randInt(battle, 0, 1);
  const d = randInt(battle, 0, 1);
  // platforms: a picket line nearer the centre, three rows apart
  place(platforms, 1, setup.defender.player, [last - 4, last - 5], evasionBonus, 3);
  place(defShips, 1, setup.defender.player, [last - 1 - d, last - d, last - 2 - d, last - 3 - d], evasionBonus);
  place(attShips, 0, setup.attacker.player, [1 + a, a, 2 + a, 3 + a], 0);
}

/** Scatter battle terrain according to the galaxy tile. Deployment hexes stay open. */
function generateTerrain(battle: BattleState): void {
  const { cols, rows, cells } = battle.grid;
  const occupied: Record<HexKey, 1> = {};
  for (const u of battle.units) occupied[key(u.pos)] = 1;
  const free = (h: Hex): boolean => {
    const k = key(h);
    if (cells[k] !== 'open' || occupied[k]) return false;
    const c = h.q + Math.floor(h.r / 2);
    return c >= 3 && c <= cols - 4; // keep both deployment zones clear
  };
  const put = (h: Hex, t: BattleTerrain): void => { if (free(h)) cells[key(h)] = t; };
  const randomHex = (): Hex => gridHex(randInt(battle, 3, cols - 4), randInt(battle, 0, rows - 1));

  if (battle.terrain === 'asteroids') {
    // dense field: clumps of rock with debris between them
    for (let i = 0; i < 9; i++) {
      const c = randomHex();
      put(c, 'asteroid');
      for (const h of hexesInRange(c, 1)) if (chance(battle, 0.4)) put(h, 'asteroid');
    }
    for (let i = 0; i < 6; i++) put(randomHex(), 'debris');
  } else if (battle.terrain === 'nebula') {
    // a few gas clouds, the odd rock
    for (let i = 0; i < 4; i++) {
      const c = randomHex();
      for (const h of hexesInRange(c, 1)) if (chance(battle, 0.8)) put(h, 'nebula');
      for (const h of hexesInRange(c, 2)) if (chance(battle, 0.2)) put(h, 'nebula');
    }
    for (let i = 0; i < 3; i++) put(randomHex(), 'asteroid');
  } else {
    // open space (or a star system): a little scattered cover
    const rocks = randInt(battle, 3, 6);
    for (let i = 0; i < rocks; i++) put(randomHex(), 'asteroid');
    const junk = randInt(battle, 2, 4);
    for (let i = 0; i < junk; i++) put(randomHex(), 'debris');
  }
}

/**
 * Build a battle directly from unit specs — no GameState needed. Used by createBattle and by
 * simulateDuel. Units appear in battle.units in deployment order (platforms, defenders, attackers).
 */
export function createBattleFromUnits(setup: BattleSetup): BattleState {
  const cells: Record<HexKey, BattleTerrain> = {};
  for (let r = 0; r < GRID_ROWS; r++) for (let c = 0; c < GRID_COLS; c++) cells[keyOf(c - Math.floor(r / 2), r)] = 'open';
  const grid: BattleGrid = { cols: GRID_COLS, rows: GRID_ROWS, cells };
  const evasionBonus = setup.terrain === 'asteroids' ? ASTEROID_DEFENCE_BONUS : 0;
  const battle: BattleState = {
    id: setup.id,
    pendingId: setup.pendingId,
    rngState: (setup.seed >>> 0) || 1,
    round: 1,
    activeSide: 0,
    maxRounds: setup.maxRounds ?? MAX_BATTLE_ROUNDS,
    grid,
    units: [],
    sides: [{ player: setup.attacker.player, retreated: false }, { player: setup.defender.player, retreated: false }],
    log: [],
    over: false,
    winner: null,
    terrain: setup.terrain,
    defenderCanRetreat: setup.defenderCanRetreat,
    defenderEvasionBonus: evasionBonus,
  };
  deploy(battle, setup, evasionBonus);
  generateTerrain(battle);
  const where: Record<Terrain, string> = {
    empty: 'in open space', system: 'in a star system', nebula: 'inside a nebula',
    asteroids: `in an asteroid field (defenders +${evasionBonus} evasion)`, blackhole: 'at the edge of a black hole',
  };
  battle.log.push(`Battle begins ${where[setup.terrain]}: ${setup.attacker.units.length} attacking vs ${setup.defender.units.length} defending.`);
  checkBattleEnd(battle);
  return battle;
}

/**
 * Create the tactical battle for a PendingBattle.
 *  attackers = every ship of pending.attackerFleetIds;
 *  defenders = every ship of ALL the defender's fleets on pending.hex, plus one platform per Defence
 *              Platform building if the hex is a system the defender owns (stats from the defender's
 *              refreshed platform design).
 * Hull and armour start from each ship's current values; shields start full. The battle gets its own
 * RNG seed drawn from the game's RNG. Does not modify the game otherwise (apply the outcome with
 * applyBattleResult).
 */
export function createBattle(state: GameState, pendingId: Id): BattleState {
  const pending = state.pendingBattles.find((p) => p.id === pendingId);
  if (!pending) throw new Error(`Unknown pending battle ${pendingId}`);

  const shipSpecs = (fleetIds: Id[]): UnitSpec[] => {
    const out: UnitSpec[] = [];
    for (const fid of fleetIds) {
      const fleet = state.fleets[fid];
      if (!fleet) continue;
      for (const sid of fleet.shipIds) {
        const ship = state.ships[sid];
        if (!ship) continue;
        out.push({
          id: ship.id, shipId: ship.id, name: ship.name,
          designName: getDesign(state, ship.designId)?.name ?? '?',
          stats: shipStats(state, ship), hull: ship.hull, armour: ship.armour,
        });
      }
    }
    return out;
  };

  const attackers = shipSpecs(pending.attackerFleetIds.filter((id) => state.fleets[id]?.owner === pending.attacker));
  const defenders = shipSpecs(fleetsAt(state, pending.hex).filter((f) => f.owner === pending.defender).map((f) => f.id));

  const system = systemAt(state, pending.hex);
  const ownsSystem = !!system && system.owner === pending.defender;
  let platforms = 0;
  if (ownsSystem && system) {
    platforms = Math.max(0, Math.floor(platformCount(system) || 0));
    if (platforms > 0) {
      const design = platformDesign(state.players[pending.defender]);
      const stats = computeStats(design);
      for (let i = 1; i <= platforms; i++) {
        defenders.push({
          id: `plat${i}`, shipId: null, name: `${system.name} Platform ${i}`, designName: design.name, stats, isPlatform: true,
        });
      }
    }
  }

  const seed = Math.floor(rand(state) * 4294967296) >>> 0;
  return createBattleFromUnits({
    id: `battle-${pending.id}`,
    pendingId: pending.id,
    seed,
    terrain: tileAt(state, pending.hex)?.terrain ?? 'empty',
    attacker: { player: pending.attacker, units: attackers },
    defender: { player: pending.defender, units: defenders },
    defenderCanRetreat: !ownsSystem && platforms === 0,
  });
}
