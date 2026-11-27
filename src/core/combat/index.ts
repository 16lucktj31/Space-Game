/** STUB — owned by the SHIPS & COMBAT agent. Public API of the tactical combat engine (see DESIGN.md §6). */
import type { BattleResult, GameState, Id } from '../types';

/** Create the battle for a pending battle, fight it with the battle AI on both sides, and apply the result to the game. */
export function resolvePendingAuto(state: GameState, pendingId: Id): BattleResult {
  void state; void pendingId;
  throw new Error('not implemented');
}
