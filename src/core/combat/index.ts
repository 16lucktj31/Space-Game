/**
 * Public API of the tactical combat engine (DESIGN.md §6). Owned by the SHIPS & COMBAT agent.
 *
 *   createBattle(state, pendingId) → BattleState          (plain JSON, own rngState — can be saved mid-battle)
 *   legalMoves / movePath / moveUnit                       movement and free turning
 *   previewAttack / attack                                 the attack maths (see engine.ts header)
 *   endSideTurn / retreat / canRetreat / isOver            turn order and endings
 *   runBattleAi / autoResolve                              battle AI (same engine as a played battle)
 *   battleResult / applyBattleResult / resolvePendingAuto  writing the outcome back into the game
 *   simulateDuel / createDuelBattle / createBattleFromUnits  GameState-free battles for the balance sim
 */
export * from './types';
export * from './constants';
export {
  unitById, unitAt, livingUnits, terrainAt, dirBetween, arcOf, arcFromPositions, hitChance, interceptChance, flakReduction,
  fighterSizeMultiplier, shieldsActive, splitDamage, legalMoves, reachable, movePath, moveUnit, moveUnitPath, previewAttack, attack,
  endSideTurn, canRetreat, retreat, isOver,
} from './engine';
export { createBattle, createBattleFromUnits, gridHex, hexToCell } from './setup';
export { runBattleAi, autoResolve, sideStrength } from './ai';
export { battleResult, applyBattleResult, resolvePendingAuto } from './result';
export { simulateDuel, createDuelBattle } from './duel';
export type { DuelResult, DuelDesign } from './duel';
