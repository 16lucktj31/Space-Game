/** Global rule constants shared by several systems. Lead-owned; tune with care. */
import type { Difficulty, GalaxySize, Personality } from '../types';

export const GALAXY_RADIUS: Record<GalaxySize, number> = { small: 9, medium: 12, large: 15 };

export const START_CREDITS = 120;
/** Fraction of all star systems one player must own for a Dominance victory. */
export const DOMINANCE_FRACTION = 0.6;
/** Credits needed per missing production point when rush-buying. */
export const RUSH_COST_PER_POINT = 2;
/** Fraction of max hull+armour repaired per turn. */
export const REPAIR_AT_COLONY = 0.1;
export const REPAIR_AT_SHIPYARD = 0.25;
/** Building slots = BASE + sum of planet sizes (+ tech bonuses). */
export const BASE_BUILDING_SLOTS = 2;
/** Galaxy-map movement cost to ENTER a tile. Black holes cannot be entered. */
export const MOVE_COST = { empty: 1, system: 1, nebula: 1, asteroids: 2, blackhole: Infinity } as const;
/** Defender's accuracy-penalty bonus when the battle is in an asteroid field (percentage points). */
export const ASTEROID_DEFENCE_BONUS = 15;
/** Fleets ending a turn within this distance of a black hole get pulled one hex closer. */
export const BLACKHOLE_PULL_RANGE = 2;
/** Fraction of max hull lost per turn by ships adjacent to a black hole. */
export const BLACKHOLE_DAMAGE = 0.15;
/** Minimum turns a non-aggression pact lasts before it can be cancelled cleanly. */
export const PACT_MIN_TURNS = 10;
/** Tactical battles end in a draw after this many rounds. */
export const MAX_BATTLE_ROUNDS = 30;

export interface DifficultyMods {
  /** multiplier on AI colony yields */
  aiYieldMult: number;
  /** multiplier on how readily the AI declares war on the human */
  aiAggression: number;
  /** AI sees the whole map (never on easy/normal) */
  aiOmniscient: boolean;
}
export const DIFFICULTY: Record<Difficulty, DifficultyMods> = {
  easy: { aiYieldMult: 0.75, aiAggression: 0.6, aiOmniscient: false },
  normal: { aiYieldMult: 1.0, aiAggression: 1.0, aiOmniscient: false },
  hard: { aiYieldMult: 1.3, aiAggression: 1.3, aiOmniscient: false },
};

export const PERSONALITIES: Record<Personality, { title: string; blurb: string }> = {
  warlord: { title: 'Warlord', blurb: 'Aggressive. Builds big fleets and attacks early.' },
  turtle: { title: 'Turtle', blurb: 'Cautious. Fortifies colonies and rarely starts wars.' },
  coloniser: { title: 'Coloniser', blurb: 'Expansionist. Grabs every system it can reach.' },
  scientist: { title: 'Scientist', blurb: 'Tech-rusher. Aims for the Dyson Sphere.' },
};

export const AI_FACTIONS: { name: string; color: string; personality: Personality }[] = [
  { name: 'Krull Dominion', color: '#ff4d5a', personality: 'warlord' },
  { name: 'Aegis Concord', color: '#ffc857', personality: 'turtle' },
  { name: 'Verdani Sprawl', color: '#5fe08a', personality: 'coloniser' },
  { name: 'Lumen Collective', color: '#c58bff', personality: 'scientist' },
];
export const PLAYER_COLORS = ['#4db8ff', '#ff8a3d', '#ff6fd8', '#7dffe1'];
