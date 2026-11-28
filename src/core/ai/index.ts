/**
 * AI factions. Owned by the AI agent.
 *
 * One call to runAiTurn plays a whole turn for one faction:
 *   intel → diplomacy → research → ship design → fleet orders → build queues.
 * The AI only ever uses what the faction can legitimately know (see context.ts / intel.ts) and all
 * of its memory lives in player.ai as plain JSON (see memory.ts). Each phase is guarded separately:
 * a failure in one is counted in memory (`errors`, `lastError`) and the others still run.
 */
import type { GameState, PlayerId } from '../types';
import { buildContext, type Ctx } from './context';
import { runDesigns } from './design';
import { runDiplomacy } from './diplomacy';
import { runEconomy } from './economy';
import { updateIntel } from './intel';
import { getMemory } from './memory';
import { runFleets } from './military';
import { runResearch } from './research';

export { chooseLoadout, weaponEffectiveness, type Loadout } from './design';
export { emptyProfile, profileOf, type EnemyProfile } from './intel';
export { getMemory, type AiMemory } from './memory';
export { buildContext } from './context';
export { scoreTechs } from './research';
export { warDesire, WAR_THRESHOLD } from './diplomacy';
export { PROFILES } from './personality';

/** Take one full turn for an AI player: research, build queues, ship design, fleet orders, diplomacy. */
export function runAiTurn(state: GameState, pid: PlayerId): void {
  const player = state?.players?.[pid];
  if (!player || !player.alive || state.phase === 'gameover') return;
  const mem = getMemory(player);
  let ctx: Ctx;
  try {
    ctx = buildContext(state, pid);
  } catch (err) {
    mem.errors += 1;
    mem.lastError = `context: ${String((err as Error)?.stack ?? err)}`.slice(0, 600);
    return;
  }
  const phase = (name: string, fn: (c: Ctx) => void): void => {
    if (!player.alive || state.winner) return;
    try {
      fn(ctx);
    } catch (err) {
      mem.errors += 1;
      mem.lastError = `${name}: ${String((err as Error)?.stack ?? err)}`.slice(0, 600);
    }
  };
  phase('intel', updateIntel);
  phase('diplomacy', runDiplomacy);
  phase('research', runResearch);
  phase('design', runDesigns);
  phase('fleets', runFleets);
  phase('economy', runEconomy);
}
