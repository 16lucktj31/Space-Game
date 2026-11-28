/** Personality profiles: every number that makes one AI faction play differently from another. */
import type { Branch, Difficulty, Personality } from '../types';

export interface Profile {
  /** share of gross credit income the faction is willing to spend on ship upkeep in peacetime */
  upkeepShare: number;
  /** multiplier on the standing fleet it aims for (see economy.ts) */
  fleetSize: number;
  /** minimum number of warships it wants however poor it is */
  minWarships: number;
  /** fraction of warship power kept at home as a defence reserve */
  reserve: number;
  /** own power must beat the estimated defence by this factor before it attacks */
  attackMargin: number;
  /** own power must beat an intruder by this factor before it sorties to fight it */
  defendMargin: number;
  /** outpost ships in flight / in queues at once */
  maxOutposts: number;
  /** scouts it likes to keep while there is space left to explore */
  scouts: number;
  /** defence platforms wanted in an ordinary colony / a border or threatened colony */
  platforms: number;
  borderPlatforms: number;
  /** building weights */
  wProduction: number;
  wResearch: number;
  wCredits: number;
  /** research branch weights */
  branch: Record<Branch, number>;
  /** extra pull toward the capstone tech (Dyson Theory) */
  dysonPull: number;
  /** base desire to declare war (see diplomacy.ts) */
  warBase: number;
  /** wars it is willing to fight at once */
  maxWars: number;
  /** first turn (normal difficulty) on which it may declare war */
  earliestWar: number;
  /** turns of stalemate before it sues for peace */
  warPatience: number;
  /** attitude needed before it offers a pact */
  pactAttitude: number;
}

export const PROFILES: Record<Personality, Profile> = {
  warlord: {
    fleetSize: 1.25, upkeepShare: 0.75, minWarships: 3, reserve: 0.15, attackMargin: 1.15, defendMargin: 0.9,
    maxOutposts: 2, scouts: 2, platforms: 1, borderPlatforms: 2,
    wProduction: 1.25, wResearch: 0.75, wCredits: 1.1,
    branch: { weapons: 1.7, defence: 0.9, propulsion: 1.25, economy: 0.8, special: 0.5 },
    dysonPull: 0.6, warBase: 30, maxWars: 2, earliestWar: 34, warPatience: 45, pactAttitude: 45,
  },
  turtle: {
    fleetSize: 0.75, upkeepShare: 0.5, minWarships: 2, reserve: 0.55, attackMargin: 1.4, defendMargin: 1.0,
    maxOutposts: 2, scouts: 2, platforms: 3, borderPlatforms: 3,
    wProduction: 1.15, wResearch: 1.0, wCredits: 1.15,
    branch: { weapons: 0.8, defence: 1.7, propulsion: 0.7, economy: 1.3, special: 0.8 },
    dysonPull: 1.0, warBase: -30, maxWars: 1, earliestWar: 45, warPatience: 20, pactAttitude: 5,
  },
  coloniser: {
    fleetSize: 1.0, upkeepShare: 0.5, minWarships: 2, reserve: 0.3, attackMargin: 1.25, defendMargin: 1.0,
    maxOutposts: 4, scouts: 3, platforms: 1, borderPlatforms: 2,
    wProduction: 1.2, wResearch: 0.9, wCredits: 1.2,
    branch: { weapons: 0.9, defence: 0.85, propulsion: 1.5, economy: 1.35, special: 1.2 },
    dysonPull: 0.8, warBase: 4, maxWars: 1, earliestWar: 38, warPatience: 30, pactAttitude: 20,
  },
  scientist: {
    fleetSize: 0.8, upkeepShare: 0.5, minWarships: 3, reserve: 0.45, attackMargin: 1.3, defendMargin: 1.0,
    maxOutposts: 3, scouts: 2, platforms: 1, borderPlatforms: 2,
    wProduction: 1.05, wResearch: 2.6, wCredits: 1.0,
    branch: { weapons: 0.7, defence: 1.0, propulsion: 0.8, economy: 1.6, special: 1.2 },
    dysonPull: 2.2, warBase: -18, maxWars: 1, earliestWar: 40, warPatience: 22, pactAttitude: 8,
  },
};

/** Difficulty tweaks that are about behaviour, not information: easy AIs commit later and with less focus. */
export interface DifficultyBehaviour {
  /** multiplier on attack margins (easy AIs are less decisive: they wait for bigger odds… */
  marginMult: number;
  /** …but also field smaller task forces before committing) */
  minTaskForce: number;
  /** added to the earliest-war turn */
  warDelay: number;
  /** turns between re-evaluations of designs / research focus (slower reaction on easy) */
  reactEvery: number;
}

export const DIFFICULTY_BEHAVIOUR: Record<Difficulty, DifficultyBehaviour> = {
  easy: { marginMult: 1.15, minTaskForce: 3, warDelay: 15, reactEvery: 14 },
  normal: { marginMult: 1.0, minTaskForce: 4, warDelay: 0, reactEvery: 8 },
  hard: { marginMult: 0.95, minTaskForce: 4, warDelay: -4, reactEvery: 5 },
};
