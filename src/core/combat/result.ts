/** Turning a finished battle into a BattleResult and writing it back into the game. */
import { atWar, addAttitude } from '../diplomacy';
import { captureSystem } from '../economy';
import { distance, neighbors } from '../hex';
import { removeShip } from '../movement';
import { addEvent, fleetsAt, systemAt, tileAt } from '../state';
import type { BattleResult, Fleet, GameState, Hex, Id, PlayerId } from '../types';
import { checkElimination } from '../victory';
import { recomputeVisibility } from '../visibility';
import { autoResolve } from './ai';
import { createBattle } from './setup';
import type { BattleResultEx, BattleState } from './types';

/**
 * Summarise a battle (normally a finished one) as a BattleResult.
 *  - winner: the winning PLAYER, or null for a draw / unfinished battle;
 *  - retreated: the losing side withdrew rather than being wiped out;
 *  - survivors: remaining hull / armour of every ship still alive (rounded to whole points, hull ≥ 1);
 *  - summary[player]: ships (not platforms) before, ships lost, damage dealt, platforms lost.
 * The returned object also carries `kills`, `attackerRetreated` and `defenderRetreated` (BattleResultEx).
 */
export function battleResult(battle: BattleState): BattleResultEx {
  const attacker = battle.sides[0].player;
  const defender = battle.sides[1].player;
  const summary: BattleResult['summary'] = {
    [attacker]: { shipsBefore: 0, shipsLost: 0, damageDealt: 0, platformsLost: 0 },
  };
  if (!summary[defender]) summary[defender] = { shipsBefore: 0, shipsLost: 0, damageDealt: 0, platformsLost: 0 };
  const destroyedShipIds: Id[] = [];
  const survivors: BattleResult['survivors'] = [];
  const kills: Record<Id, number> = {};
  for (const u of battle.units) {
    const s = summary[battle.sides[u.side].player];
    s.damageDealt += u.damageDealt;
    if (u.isPlatform || u.shipId === null) {
      if (u.isPlatform && !u.alive) s.platformsLost += 1;
      else if (!u.isPlatform) { s.shipsBefore += 1; if (!u.alive) s.shipsLost += 1; }
      continue;
    }
    s.shipsBefore += 1;
    if (u.kills > 0) kills[u.shipId] = u.kills;
    if (u.alive) survivors.push({ shipId: u.shipId, hull: Math.max(1, Math.round(u.hull)), armour: Math.max(0, Math.round(u.armour)) });
    else { s.shipsLost += 1; destroyedShipIds.push(u.shipId); }
  }
  for (const pid of Object.keys(summary)) summary[Number(pid)].damageDealt = Math.round(summary[Number(pid)].damageDealt);
  const winner: PlayerId | null = battle.over && battle.winner !== null ? battle.sides[battle.winner].player : null;
  const loser = battle.winner === null ? null : battle.sides[battle.winner === 0 ? 1 : 0];
  return {
    pendingId: battle.pendingId,
    attacker,
    defender,
    winner,
    rounds: battle.round,
    retreated: !!loser && loser.retreated,
    destroyedShipIds,
    survivors,
    summary,
    systemCaptured: null,
    log: [...battle.log],
    kills,
    attackerRetreated: battle.sides[0].retreated,
    defenderRetreated: battle.sides[1].retreated,
  };
}

/**
 * Where a defender that withdrew goes: the adjacent passable hex furthest from where the attacker
 * came from, holding nobody else's fleets. Falls back to any adjacent hex without an enemy
 * (at-war) fleet. null = nowhere to go.
 */
function retreatHex(state: GameState, from: Hex, attackerFrom: Hex, defender: PlayerId): Hex | null {
  let best: Hex | null = null;
  let bestScore = -Infinity;
  for (const n of neighbors(from)) {
    const tile = tileAt(state, n);
    if (!tile || tile.terrain === 'blackhole') continue;
    if (n.q === attackerFrom.q && n.r === attackerFrom.r) continue;
    const others = fleetsAt(state, n).filter((f) => f.owner !== defender);
    if (others.some((f) => atWar(state, defender, f.owner))) continue;
    const sys = systemAt(state, n);
    if (sys && sys.owner !== null && sys.owner !== defender && atWar(state, defender, sys.owner)) continue;
    let score = distance(n, attackerFrom) * 10;
    if (others.length === 0) score += 100;           // a truly free hex is much preferred
    if (sys && sys.owner === defender) score += 5;   // home is best
    if (tile.terrain === 'asteroids') score -= 1;
    if (score > bestScore) { bestScore = score; best = n; }
  }
  return best;
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Write a battle's outcome into the game:
 *  - survivors keep their hull / armour damage, destroyed ships are removed (movement.removeShip);
 *  - Ship.kills and both players' stats (shipsLost, shipsDestroyed, battlesWon / battlesLost) are updated;
 *  - ATTACKER WON: if the defender withdrew, its surviving fleets on the hex first fall back to an
 *    adjacent hex (see retreatHex; if there is nowhere to go they hold the hex and the attacker stays
 *    put). Then the attacking fleets move onto the hex with no moves left, and if it is the
 *    defender's system it is captured (economy.captureSystem) and result.systemCaptured is set;
 *  - attacker lost / withdrew / draw: the attacking fleets stay on fromHex, with no moves left;
 *  - the pending battle is removed, both players get a 'battle' event, the side that lost ships
 *    resents it ("You destroyed our ships", −3 per ship, at most −20 per battle, fading 0.5 a turn),
 *    visibility is recomputed and elimination is checked.
 */
export function applyBattleResult(state: GameState, result: BattleResult): void {
  const ex = result as Partial<BattleResultEx> & BattleResult;
  const pendingIndex = state.pendingBattles.findIndex((p) => p.id === result.pendingId);
  const pending = pendingIndex >= 0 ? state.pendingBattles[pendingIndex] : null;
  const { attacker, defender } = result;

  // 1. damage and kills on survivors
  for (const s of result.survivors) {
    const ship = state.ships[s.shipId];
    if (!ship) continue;
    ship.hull = s.hull;
    ship.armour = s.armour;
  }
  if (ex.kills) {
    for (const id of Object.keys(ex.kills)) {
      const ship = state.ships[id];
      if (ship) ship.kills += ex.kills[id];
    }
  }

  // 2. losses
  const lost: Record<number, number> = { [attacker]: 0, [defender]: 0 };
  for (const id of result.destroyedShipIds) {
    const ship = state.ships[id];
    if (!ship) continue;
    lost[ship.owner] = (lost[ship.owner] ?? 0) + 1;
    removeShip(state, id);
  }
  const pa = state.players[attacker];
  const pd = state.players[defender];
  if (pa && pd) {
    pa.stats.shipsLost += lost[attacker];
    pd.stats.shipsLost += lost[defender];
    pa.stats.shipsDestroyed += lost[defender];
    pd.stats.shipsDestroyed += lost[attacker];
    if (result.winner === attacker) { pa.stats.battlesWon += 1; pd.stats.battlesLost += 1; }
    else if (result.winner === defender) { pd.stats.battlesWon += 1; pa.stats.battlesLost += 1; }
  }

  // 3. who holds the field
  const hex = pending?.hex ?? null;
  const system = hex ? systemAt(state, hex) : undefined;
  if (pending && hex) {
    const attackFleets: Fleet[] = pending.attackerFleetIds.map((id) => state.fleets[id]).filter((f): f is Fleet => !!f && f.owner === attacker);
    let advance = result.winner === attacker && attackFleets.some((f) => f.shipIds.length > 0);
    if (advance) {
      const holdouts = fleetsAt(state, hex).filter((f) => f.owner === defender && f.shipIds.length > 0);
      if (holdouts.length > 0) {
        const to = retreatHex(state, hex, pending.fromHex, defender);
        if (to) {
          for (const f of holdouts) { f.hex = { q: to.q, r: to.r }; f.path = null; f.movesLeft = 0; }
        } else {
          advance = false; // cornered: they could not leave, so the attacker cannot move in
        }
      }
    }
    for (const f of attackFleets) {
      f.movesLeft = 0;
      f.path = null;
      if (advance) f.hex = { q: hex.q, r: hex.r };
    }
    if (advance && system && system.owner === defender) {
      captureSystem(state, system.id, attacker);
      result.systemCaptured = system.id;
    }
    state.pendingBattles.splice(pendingIndex, 1);
  }

  // 4. notifications
  const place = system ? `at ${system.name}` : hex ? `at ${hex.q},${hex.r}` : '';
  const describe = (me: PlayerId, foe: PlayerId): string => {
    const foeName = state.players[foe]?.name ?? 'the enemy';
    const mine = result.summary[me];
    const theirs = result.summary[foe];
    const head = result.winner === null
      ? `Battle ${place} against ${foeName} ended in a draw`
      : result.winner === me
        ? `Victory ${place} against ${foeName}${result.retreated ? ' — the enemy withdrew' : ''}`
        : `Defeat ${place} against ${foeName}${result.retreated ? ' — our forces withdrew' : ''}`;
    const bits = [`destroyed ${plural(theirs?.shipsLost ?? 0, 'ship')}`];
    if ((theirs?.platformsLost ?? 0) > 0) bits.push(plural(theirs.platformsLost, 'platform'));
    let text = `${head}: ${bits.join(' and ')}, lost ${plural(mine?.shipsLost ?? 0, 'ship')}.`;
    if (result.systemCaptured && system) text += me === attacker ? ` ${system.name} is ours.` : ` ${system.name} has fallen.`;
    return text.replace(/\s+/g, ' ');
  };
  if (pa && pd) {
    addEvent(state, attacker, 'battle', describe(attacker, defender), hex ?? undefined);
    addEvent(state, defender, 'battle', describe(defender, attacker), hex ?? undefined);
    // 5. grudges
    if (lost[attacker] > 0) addAttitude(state, attacker, defender, 'You destroyed our ships', -Math.min(20, 3 * lost[attacker]), 0.5);
    if (lost[defender] > 0) addAttitude(state, defender, attacker, 'You destroyed our ships', -Math.min(20, 3 * lost[defender]), 0.5);
  }

  recomputeVisibility(state);
  checkElimination(state);
}

/** Create the battle for a pending battle, fight it with the battle AI on both sides, and apply the result to the game. */
export function resolvePendingAuto(state: GameState, pendingId: Id): BattleResult {
  const battle = createBattle(state, pendingId);
  autoResolve(battle);
  const result = battleResult(battle);
  applyBattleResult(state, result);
  return result;
}
