/** STUB — owned by the ECONOMY & TURN agent. The turn loop. */
import type { GameState } from './types';

/**
 * The human pressed End Turn.
 *  1. continue the human's stored fleet paths
 *  2. each living AI in order: ai.runAiTurn(state, pid)   (AI-vs-AI battles auto-resolve inside moveFleet)
 *  3. if state.pendingBattles is non-empty → phase = 'battles' and RETURN (the UI resolves them, then calls finishTurn)
 *  4. otherwise call finishTurn(state)
 */
export function endTurn(state: GameState): void { void state; }

/**
 * Finish the round once no battles are pending: for every living player processEconomy; applyBlackHoles;
 * diplomacy.tickDiplomacy; victory.checkElimination + checkVictory; turn += 1; resetMoves; recomputeVisibility;
 * phase = 'player' (or 'gameover').
 * Throws if battles are still pending.
 */
export function finishTurn(state: GameState): void { void state; }
