/**
 * Tunable numbers of the tactical combat engine (the weapon-vs-layer multipliers live in
 * designs.COUNTER_TABLE; MAX_BATTLE_ROUNDS and ASTEROID_DEFENCE_BONUS live in data/rules.ts).
 * Tuned with `npm run balance` — see BALANCE.md.
 */
import type { Arc, BattleTerrain } from './types';

/** Battlefield size in hexes (odd-row offset layout, see setup.gridHex). */
export const GRID_COLS = 15;
export const GRID_ROWS = 11;

/** Hit chance is clamped to this range (percent). */
export const MIN_HIT = 5;
export const MAX_HIT = 95;
/** Accuracy lost when the target is further than half the weapon's range (rounded up). */
export const LONG_RANGE_PENALTY = 10;
/** Accuracy lost when the TARGET sits in this terrain. */
export const COVER: Record<BattleTerrain, number> = { open: 0, asteroid: 20, nebula: 10, debris: 0 };
/** Movement points needed to ENTER a hex of this terrain. */
export const ENTER_COST: Record<BattleTerrain, number> = { open: 1, asteroid: 2, nebula: 1, debris: 2 };

/** Damage multiplier by the arc of the target that is hit. */
export const ARC_DAMAGE: Record<Arc, number> = { front: 1, flank: 1.25, rear: 1.5 };
/** Fraction of the damage that skips the shield layer, by arc. */
export const ARC_SHIELD_BYPASS: Record<Arc, number> = { front: 0, flank: 0.25, rear: 0.5 };

/** Each point of the target's own point defence gives this independent chance to stop a missile. */
export const PD_INTERCEPT = 0.25;
/** …and each point of PD on a friendly unit within AREA_DEFENCE_RANGE gives this (half-strength area defence). */
export const PD_AREA_INTERCEPT = 0.125;
export const PD_MAX_INTERCEPT = 0.85;

/** Each point of the target's own flak removes this share of the remaining fighter damage. */
export const FLAK_REDUCTION = 0.35;
/** …and each point of flak on a friendly unit within AREA_DEFENCE_RANGE removes this share. */
export const FLAK_AREA_REDUCTION = 0.175;
export const FLAK_MAX_REDUCTION = 0.85;
/** Friendly PD / flak covers units this many hexes away. */
export const AREA_DEFENCE_RANGE = 1;

/** Fighter damage multiplier against big hulls (size >= FIGHTER_BIG_SIZE) and small hulls (size <= FIGHTER_SMALL_SIZE). */
export const FIGHTER_BIG_SIZE = 4;
export const FIGHTER_BIG_BONUS = 1.35;
export const FIGHTER_SMALL_SIZE = 2;
export const FIGHTER_SMALL_PENALTY = 0.6;

/** Every hit's damage is multiplied by a random factor in [1 − spread, 1 + spread]. */
export const DAMAGE_SPREAD = 0.1;

/** A unit whose hull falls below this is destroyed (avoids ships surviving on a rounding error). */
export const DEATH_THRESHOLD = 0.5;

/** Share of a ship's strategic repair rate (fraction of max hull+armour per turn) applied each battle ROUND. */
export const BATTLE_REPAIR_FACTOR = 0.5;

/** Retreat: each withdrawing ship has this chance to take RETREAT_HIT_DAMAGE × max hull (never fatal). */
export const RETREAT_HIT_CHANCE = 0.25;
export const RETREAT_HIT_DAMAGE = 0.2;

/** Battle AI: an attacking fleet withdraws from this round on when its strength is below this share of the enemy's. */
export const AI_RETREAT_ROUND = 4;
export const AI_RETREAT_RATIO = 0.2;
