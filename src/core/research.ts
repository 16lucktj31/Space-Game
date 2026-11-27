/** STUB — owned by the RESEARCH, DIPLOMACY & SAVES agent. Tech tree logic (tech data lives in data/techs.ts). */
import type { GameState, Player, PlayerId, TechBonus, TechDef, TechId } from './types';

/** Summed bonuses from every tech the player has researched (all fields present, 0 when none). */
export function playerBonuses(state: GameState, pid: PlayerId): Required<TechBonus> {
  void state; void pid;
  return { creditsPct: 0, productionPct: 0, researchPct: 0, sensorRange: 0, repairRate: 0, buildingSlots: 0 };
}
export function getTech(id: TechId): TechDef | undefined { void id; return undefined; }
export function isResearched(player: Player, id: TechId): boolean { return player.research.researched.includes(id); }
/** Prerequisites met and not yet researched. */
export function canResearch(player: Player, id: TechId): boolean { void player; void id; return false; }
export function availableTechs(player: Player): TechDef[] { void player; return []; }
/** Make this the current project (keeps progress only if it is already current). Missing prerequisites are queued first automatically. */
export function setResearch(state: GameState, pid: PlayerId, id: TechId): boolean { void state; void pid; void id; return false; }
/** Turns to finish at the given research per turn (Infinity if 0). */
export function turnsToResearch(player: Player, id: TechId, researchPerTurn: number): number { void player; void id; void researchPerTurn; return Infinity; }
/** Add research points; completes techs (unlocking components/hulls/buildings/projects, raising events), carries overflow into the next queued tech. */
export function processResearch(state: GameState, pid: PlayerId, points: number): void { void state; void pid; void points; }
/** Instantly grant a tech with all its unlocks (used by setup/tests/cheats). */
export function grantTech(state: GameState, pid: PlayerId, id: TechId): void { void state; void pid; void id; }
