/** The AI's saved memory (player.ai). Plain JSON only. */
import type { Id, Personality, Player, PlayerId } from '../types';

export interface DesignSeen { n: number; turn: number }

export interface RivalIntel {
  /** rival ship designs this AI has seen: most ships of it seen at once, and when */
  designs: Record<Id, DesignSeen>;
  lastSeen: number;
  /** largest total fleet power seen in one turn, and when */
  peakPower: number;
  peakTurn: number;
  /** power of one of their defence platforms, as last observed (0 = never seen one) */
  platPower: number;
}

export interface Sighting {
  owner: PlayerId; q: number; r: number; power: number; ships: number; armed: boolean; turn: number;
}

/** What was last seen defending a foreign colony. */
export interface SysDef { platforms: number; fleet: number; turn: number }

export type FleetKind = 'scout' | 'outpost' | 'war';
export interface FleetRole {
  kind: FleetKind;
  /** scout: explore | patrol | picket · outpost: settle | wait · war: garrison | rally | attack | defend | repair | reinforce */
  task: string;
  /** destination hex key */
  target?: string;
  /** destination / post system */
  sys?: Id;
  /** turn the current task was assigned */
  turn: number;
  /** turn + hex of the last time the fleet moved (idle detection) */
  movedTurn?: number;
}

export type DesignRole = 'line' | 'escort' | 'strike' | 'carrier';

export interface AiMemory {
  v: number;
  /** used when the player has no personality of its own (the human seat in headless playtests) */
  personality?: Personality;
  rivals: Record<number, RivalIntel>;
  /** remembered foreign fleets by fleet id */
  sightings: Record<Id, Sighting>;
  sysDef: Record<Id, SysDef>;
  roles: Record<Id, FleetRole>;
  /** wars in progress: when they began for us and when we last took a colony */
  wars: Record<number, { since: number; lastProgress: number; lost: number; taken: number; defensive?: boolean }>;
  /** the enemy colony the main task force is going for */
  targetSys: Id | null;
  targetTurn: number;
  designs: {
    roles: Partial<Record<DesignRole, Id>>;
    mk: Partial<Record<DesignRole, number>>;
    sig: string;
    turn: number;
    /** superseded designs waiting to be retired (still referenced by a queue) */
    obsolete: Id[];
  };
  diplo: {
    lastPeace: Record<number, number>;
    lastPact: Record<number, number>;
    pactCancelled: Record<number, number>;
    lastWar: number;
  };
  researchEval: number;
  /** colonies we had last turn (to notice losses) */
  colonies: number;
  /** errors swallowed by runAiTurn — the playtest fails on any */
  errors: number;
  lastError: string;
  counters: {
    warsDeclared: number; peaceOffers: number; pactOffers: number; designsMade: number; rushes: number; scrapped: number;
    /** battles this AI started, ships it sent into them, and defenders it had seen on the target hex */
    battles?: number; attackShips?: number; defendShips?: number;
  };
}

const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Get (creating or repairing if needed) the AI memory of a player. */
export function getMemory(player: Player): AiMemory {
  if (!obj(player.ai)) player.ai = {};
  const m = player.ai as unknown as Partial<AiMemory>;
  if (typeof m.v !== 'number') m.v = 1;
  if (!obj(m.rivals)) m.rivals = {};
  if (!obj(m.sightings)) m.sightings = {};
  if (!obj(m.sysDef)) m.sysDef = {};
  if (!obj(m.roles)) m.roles = {};
  if (!obj(m.wars)) m.wars = {};
  if (typeof m.targetSys !== 'string') m.targetSys = null;
  if (typeof m.targetTurn !== 'number') m.targetTurn = 0;
  if (!obj(m.designs)) m.designs = { roles: {}, mk: {}, sig: '', turn: -99, obsolete: [] };
  const d = m.designs;
  if (!obj(d.roles)) d.roles = {};
  if (!obj(d.mk)) d.mk = {};
  if (typeof d.sig !== 'string') d.sig = '';
  if (typeof d.turn !== 'number') d.turn = -99;
  if (!Array.isArray(d.obsolete)) d.obsolete = [];
  if (!obj(m.diplo)) m.diplo = { lastPeace: {}, lastPact: {}, pactCancelled: {}, lastWar: -99 };
  const dp = m.diplo;
  if (!obj(dp.lastPeace)) dp.lastPeace = {};
  if (!obj(dp.lastPact)) dp.lastPact = {};
  if (!obj(dp.pactCancelled)) dp.pactCancelled = {};
  if (typeof dp.lastWar !== 'number') dp.lastWar = -99;
  if (typeof m.researchEval !== 'number') m.researchEval = -99;
  if (typeof m.colonies !== 'number') m.colonies = 0;
  if (typeof m.errors !== 'number') m.errors = 0;
  if (typeof m.lastError !== 'string') m.lastError = '';
  if (!obj(m.counters)) m.counters = { warsDeclared: 0, peaceOffers: 0, pactOffers: 0, designsMade: 0, rushes: 0, scrapped: 0 };
  return m as AiMemory;
}

export function rivalIntel(mem: AiMemory, pid: PlayerId): RivalIntel {
  let r = mem.rivals[pid];
  if (!obj(r)) {
    r = { designs: {}, lastSeen: -99, peakPower: 0, peakTurn: -99, platPower: 0 };
    mem.rivals[pid] = r;
  }
  if (!obj(r.designs)) r.designs = {};
  return r;
}
