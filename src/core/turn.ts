/** The turn loop (DESIGN.md §11). Owned by the ECONOMY & TURN agent. */
import { runAiTurn } from './ai';
import { BUILDINGS } from './data/buildings';
import { atWar, tickDiplomacy } from './diplomacy';
import { processEconomy } from './economy';
import { applyBlackHoles, continueFleetPaths, resetMoves } from './movement';
import { addEvent, systemAt } from './state';
import { checkElimination, checkVictory } from './victory';
import { recomputeVisibility } from './visibility';
import { HUMAN } from './types';
import type { GameState, PendingBattle } from './types';

function battleStillValid(state: GameState, b: PendingBattle): boolean {
  const attacker = state.players[b.attacker];
  const defender = state.players[b.defender];
  if (!attacker?.alive || !defender?.alive) return false;
  if (!atWar(state, b.attacker, b.defender)) return false;

  // attackers: fleets that still exist, still belong to the attacker and still hold ships
  b.attackerFleetIds = b.attackerFleetIds.filter((id) => {
    const f = state.fleets[id];
    return !!f && f.owner === b.attacker && f.shipIds.some((s) => !!state.ships[s]);
  });
  if (b.attackerFleetIds.length === 0) return false;

  // defenders: any fleet with ships on the contested hex, or platforms at a colony there
  for (const id in state.fleets) {
    const f = state.fleets[id];
    if (f.owner === b.defender && f.hex.q === b.hex.q && f.hex.r === b.hex.r && f.shipIds.some((s) => !!state.ships[s])) return true;
  }
  const sys = systemAt(state, b.hex);
  return !!sys && sys.owner === b.defender && !!sys.colony?.buildings.some((x) => BUILDINGS[x]?.platform);
}

/**
 * Drop pending battles that can no longer be fought: a side is dead, the two are no longer at war,
 * the attacking fleets are gone, or the defender has no ships/platforms left on the hex.
 * Also trims vanished fleets out of `attackerFleetIds`. Returns how many battles were dropped.
 */
export function prunePendingBattles(state: GameState): number {
  const before = state.pendingBattles.length;
  state.pendingBattles = state.pendingBattles.filter((b) => battleStillValid(state, b));
  return before - state.pendingBattles.length;
}

/** May the human press End Turn right now? */
export function canEndTurn(state: GameState): { ok: boolean; reason?: string } {
  if (state.phase === 'gameover') return { ok: false, reason: 'The game is over' };
  if (state.phase === 'battles' || state.pendingBattles.length > 0) return { ok: false, reason: 'Resolve pending battles first' };
  return { ok: true };
}

/**
 * The human pressed End Turn.
 *  1. continue the human's stored fleet paths
 *  2. each living AI in order: ai.runAiTurn(state, pid)   (AI-vs-AI battles auto-resolve inside moveFleet)
 *  3. if state.pendingBattles is non-empty → phase = 'battles' and RETURN (the UI resolves them, then calls finishTurn)
 *  4. otherwise call finishTurn(state)
 *
 * No-op when the game is over, while phase is 'battles', or while battles from the human's own turn are unresolved.
 */
export function endTurn(state: GameState): void {
  if (state.phase !== 'player') return;
  prunePendingBattles(state);
  if (state.pendingBattles.length > 0) return;

  if (state.players[HUMAN]?.alive) continueFleetPaths(state, HUMAN);

  for (const p of state.players) {
    if (p.isHuman || !p.alive) continue;
    try {
      runAiTurn(state, p.id);
    } catch (err) {
      console.error(`AI turn failed for player ${p.id} (${p.name}) on turn ${state.turn}`, err);
      addEvent(state, HUMAN, 'info', `${p.name} hesitated this turn.`);
    }
  }

  prunePendingBattles(state);
  if (state.pendingBattles.length > 0) {
    state.phase = 'battles';
    return;
  }
  finishTurn(state);
}

/**
 * Finish the round once no battles are pending: for every living player processEconomy; applyBlackHoles;
 * diplomacy.tickDiplomacy; victory.checkElimination + checkVictory; turn += 1; resetMoves; recomputeVisibility;
 * phase = 'player' (or 'gameover' — then the turn counter is left alone).
 * Throws if battles are still pending.
 */
export function finishTurn(state: GameState): void {
  if (state.phase === 'gameover') return;
  prunePendingBattles(state);
  if (state.pendingBattles.length > 0) throw new Error('finishTurn: battles are still pending');

  for (const p of state.players) {
    if (p.alive) processEconomy(state, p.id);
  }
  applyBlackHoles(state);
  tickDiplomacy(state);
  checkElimination(state);
  const winner = checkVictory(state);

  if (winner || state.winner || (state.phase as GameState['phase']) === 'gameover') {
    state.phase = 'gameover';
    recomputeVisibility(state);
    return;
  }
  state.turn += 1;
  resetMoves(state);
  recomputeVisibility(state);
  state.phase = 'player';
}
