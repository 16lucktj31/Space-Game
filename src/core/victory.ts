/** STUB — owned by the RESEARCH, DIPLOMACY & SAVES agent. */
import type { GameState, PlayerId } from './types';

export interface VictoryProgress {
  conquest: { rivalsAlive: number; rivalsTotal: number };
  science: { hasTech: boolean; projectProgress: number; projectCost: number; built: boolean };
  dominance: { owned: number; total: number; needed: number };
}

/** Mark players with no colonies as dead (removing their fleets) and raise 'eliminated' events. */
export function checkElimination(state: GameState): void { void state; }
/** Called by economy when a Dyson Sphere is completed. */
export function recordProjectBuilt(state: GameState, pid: PlayerId, projectId: string): void { void state; void pid; void projectId; }
/** Set state.winner + phase 'gameover' if anyone has won. Returns the winner or null. */
export function checkVictory(state: GameState): GameState['winner'] { void state; return null; }
export function victoryProgress(state: GameState, pid: PlayerId): VictoryProgress {
  void state; void pid;
  return { conquest: { rivalsAlive: 0, rivalsTotal: 0 }, science: { hasTech: false, projectProgress: 0, projectCost: 0, built: false }, dominance: { owned: 0, total: 0, needed: 0 } };
}
