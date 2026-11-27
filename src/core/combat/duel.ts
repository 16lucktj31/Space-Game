/** Design-vs-design battles without a GameState — used by sim/balance.ts and handy for AI what-ifs. */
import { computeStats } from '../designs';
import type { ShipDesign, Terrain } from '../types';
import { autoResolve } from './ai';
import { createBattleFromUnits } from './setup';
import type { BattleState, UnitSpec } from './types';

export interface DuelResult {
  /** 0 = fleet A (attacker), 1 = fleet B (defender), null = draw */
  winner: 0 | 1 | null;
  rounds: number;
  survivorsA: number;
  survivorsB: number;
  /** remaining hull+armour+shields of the survivors ÷ the fleet's starting total (0–1) */
  hpFractionA: number;
  hpFractionB: number;
  /** side A withdrew (the battle AI only ever retreats as the attacker) */
  retreatedA: boolean;
}

export type DuelDesign = Pick<ShipDesign, 'hullId' | 'weapons' | 'utilities'> & { name?: string };

/** Build (but do not fight) a simulator battle: fleet A attacks from the west, fleet B defends in the east. */
export function createDuelBattle(designsA: DuelDesign[], designsB: DuelDesign[], seed: number, opts: { terrain?: Terrain } = {}): BattleState {
  const specs = (designs: DuelDesign[], prefix: string): UnitSpec[] => designs.map((d, i) => ({
    id: `${prefix}${i}`, shipId: null, name: `${d.name ?? d.hullId} ${prefix.toUpperCase()}${i + 1}`,
    designName: d.name ?? d.hullId, stats: computeStats(d), isPlatform: d.hullId === 'platform',
  }));
  const b = specs(designsB, 'b');
  return createBattleFromUnits({
    id: `duel-${seed}`,
    pendingId: '',
    seed,
    terrain: opts.terrain ?? 'empty',
    attacker: { player: 0, units: specs(designsA, 'a') },
    defender: { player: 1, units: b },
    defenderCanRetreat: !b.some((u) => u.isPlatform),
  });
}

/** Fight fleet A (attacking) against fleet B (defending) with the battle AI on both sides. Deterministic per seed. */
export function simulateDuel(designsA: DuelDesign[], designsB: DuelDesign[], seed: number, opts: { terrain?: Terrain } = {}): DuelResult {
  const battle = createDuelBattle(designsA, designsB, seed, opts);
  autoResolve(battle);
  const tally = (side: 0 | 1): { n: number; frac: number } => {
    let n = 0; let cur = 0; let max = 0;
    for (const u of battle.units) {
      if (u.side !== side) continue;
      max += u.maxHull + u.maxArmour + u.maxShields;
      if (u.alive) { n += 1; cur += u.hull + u.armour + u.shields; }
    }
    return { n, frac: max > 0 ? cur / max : 0 };
  };
  const a = tally(0);
  const b = tally(1);
  return {
    winner: battle.winner, rounds: battle.round, survivorsA: a.n, survivorsB: b.n,
    hpFractionA: a.frac, hpFractionB: b.frac, retreatedA: battle.sides[0].retreated,
  };
}
