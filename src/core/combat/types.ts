/** Types of the tactical combat engine. Everything here is plain JSON so a battle can be saved mid-way. */
import type { ComponentId, Hex, HexKey, HullId, Id, PlayerId, Terrain, WeaponType, BattleResult } from '../types';

/** Terrain of one hex of the battle grid. */
export type BattleTerrain = 'open' | 'asteroid' | 'nebula' | 'debris';
/** 0 = attacker, 1 = defender. */
export type SideIndex = 0 | 1;
/** Which part of the TARGET the shot arrives at. */
export type Arc = 'front' | 'flank' | 'rear';

export interface BattleWeapon {
  componentId: ComponentId;
  name: string;
  type: WeaponType;
  damage: number;
  /** battle hexes */
  range: number;
  /** base hit chance, percent */
  accuracy: number;
  /** turns between shots (1 = every turn) */
  cooldown: number;
  /** own turns until this weapon can fire again (0 = ready) */
  ready: number;
}

export interface BattleUnit {
  /** unique inside the battle. Ships use their Ship id; platforms get `plat1`, `plat2`, … */
  id: Id;
  /** GameState ship id, or null for defence platforms (and simulator units) */
  shipId: Id | null;
  side: SideIndex;
  owner: PlayerId;
  name: string;
  designName: string;
  hullId: HullId;
  /** hull size class 1–6 (fighters care) */
  size: number;
  pos: Hex;
  /** 0–5, index into hex.DIRS (0 = east, clockwise) */
  facing: number;
  hull: number;
  armour: number;
  shields: number;
  maxHull: number;
  maxArmour: number;
  maxShields: number;
  tacticalSpeed: number;
  /** percentage points taken off attackers' accuracy (already includes the asteroid-field defender bonus) */
  evasion: number;
  pointDefence: number;
  flak: number;
  /** fraction of max hull+armour healed per battle round (see BATTLE_REPAIR_FACTOR) */
  repair: number;
  weapons: BattleWeapon[];
  /** has used its move this turn */
  moved: boolean;
  /** indices into `weapons` fired this turn */
  firedWeapons: number[];
  alive: boolean;
  isPlatform: boolean;
  /** total hit points removed from enemies */
  damageDealt: number;
  kills: number;
}

export interface BattleSide {
  player: PlayerId;
  retreated: boolean;
}

export interface BattleGrid {
  cols: number;
  rows: number;
  /** every valid hex of the battlefield → its terrain. A hex not in here is off the map. */
  cells: Record<HexKey, BattleTerrain>;
}

export interface BattleState {
  id: Id;
  /** the PendingBattle this was created from ('' for simulator battles) */
  pendingId: Id;
  /** seeded RNG cursor of this battle (rng.ts) */
  rngState: number;
  /** 1-based */
  round: number;
  /** whose turn it is. The attacker (0) moves first each round. */
  activeSide: SideIndex;
  maxRounds: number;
  grid: BattleGrid;
  units: BattleUnit[];
  sides: [BattleSide, BattleSide];
  log: string[];
  over: boolean;
  /** winning side, or null (battle still running, or a draw when `over`) */
  winner: SideIndex | null;
  /** terrain of the galaxy tile the battle is fought on */
  terrain: Terrain;
  /** false when the defender has platforms or is defending its own colony */
  defenderCanRetreat: boolean;
  /** evasion bonus the defenders received for fighting in an asteroid field (0 otherwise) — for UI */
  defenderEvasionBonus: number;
}

export interface AttackPreview {
  /** target is within the weapon's range */
  inRange: boolean;
  /** the shot is legal right now (in range, weapon ready, attacker's turn, both alive, enemies) */
  canFire: boolean;
  /** why not, when canFire is false */
  reason: string | null;
  distance: number;
  /** percent, 5–95 */
  hitChance: number;
  /** 0–1, chance the missile is shot down before the hit roll (0 for other weapons) */
  interceptChance: number;
  arc: Arc;
  /** average hit points removed by firing: on-hit total × hit chance × (1 − intercept chance) */
  expectedDamage: number;
  /** hit points removed from each layer by an average HIT */
  breakdown: { shields: number; armour: number; hull: number };
  /** an average hit would destroy the target */
  wouldKill: boolean;
  /** human-readable modifiers, e.g. "Rear attack +50%", "Lasers ×1.5 vs shields" */
  notes: string[];
}

export interface AttackOutcome {
  attackerId: Id;
  targetId: Id;
  weaponIndex: number;
  weaponName: string;
  weaponType: WeaponType;
  /** 'invalid' = the shot was not legal; nothing happened (see `reason`) */
  result: 'hit' | 'miss' | 'intercepted' | 'invalid';
  reason?: string;
  arc: Arc;
  /** percent, the chance that was rolled against */
  hitChance: number;
  interceptChance: number;
  /** hit points removed per layer (all 0 unless result === 'hit') */
  damage: { shields: number; armour: number; hull: number };
  totalDamage: number;
  /** this hit took the target's shields from above 0 to 0 */
  shieldsDown: boolean;
  destroyed: boolean;
  /** where things were, for animation */
  from: Hex;
  to: Hex;
}

export type BattleAction =
  | { type: 'move'; unitId: Id; path: Hex[]; facing: number }
  | { type: 'attack'; outcome: AttackOutcome }
  | { type: 'retreat'; side: SideIndex };

/** BattleResult plus bookkeeping that applyBattleResult uses (still plain JSON). */
export interface BattleResultEx extends BattleResult {
  /** kills scored by each surviving or destroyed ship in this battle */
  kills: Record<Id, number>;
  attackerRetreated: boolean;
  defenderRetreated: boolean;
}

/** What createBattleFromUnits needs to know about one combatant. */
export interface UnitSpec {
  id: Id;
  shipId: Id | null;
  name: string;
  designName: string;
  /** resolved design stats (designs.computeStats) */
  stats: import('../types').ShipStats;
  /** current hull / armour; default = full */
  hull?: number;
  armour?: number;
  isPlatform?: boolean;
}

export interface BattleSetup {
  id: Id;
  pendingId: Id;
  /** 32-bit seed for the battle's own RNG */
  seed: number;
  terrain: Terrain;
  attacker: { player: PlayerId; units: UnitSpec[] };
  defender: { player: PlayerId; units: UnitSpec[] };
  defenderCanRetreat: boolean;
  maxRounds?: number;
}
