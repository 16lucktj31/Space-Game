/**
 * Diplomacy: when to declare war, sue for peace, and offer pacts. Strength comparisons use only what
 * this AI knows of the other side (known colonies + fleets it has seen), never their true totals.
 */
import { PACT_MIN_TURNS } from '../data/rules';
import {
  aiPropose, cancelPact, declareWar, getAttitude, getStatus, hasContact, MIN_WAR_TURNS, playerStrength, PROPOSAL_COOLDOWN, turnsInStatus,
} from '../diplomacy';
import { distance } from '../hex';
import { chance } from '../rng';
import type { PlayerId } from '../types';
import { designStats, type Ctx } from './context';
import { knownColonies, knownStrength } from './intel';
import { openOutpostTargets } from './military';

/** Closest pair of (our colony, their known colony); 99 when we know none of theirs. */
function borderGap(ctx: Ctx, rival: PlayerId): number {
  let best = 99;
  for (const k of ctx.known) {
    if (k.owner !== rival) continue;
    for (const s of ctx.mySystems) {
      const d = distance(s.hex, k.sys.hex);
      if (d < best) best = d;
    }
  }
  return best;
}

/** How much this AI wants a war with `rival` right now (declares at >= WAR_THRESHOLD). Exported for tests. */
export function warDesire(ctx: Ctx, rival: PlayerId, myStrength: number, boxedIn: boolean): number {
  const { prof, state } = ctx;
  const theirColonies = knownColonies(ctx, rival);
  if (theirColonies === 0) return -100; // nothing we could even attack
  const theirs = Math.max(20, knownStrength(ctx, rival));
  let score = prof.warBase;
  score -= getAttitude(state, ctx.pid, rival) * 0.6;
  score += Math.max(-40, Math.min(40, (myStrength / theirs - 1) * 40));
  const gap = borderGap(ctx, rival);
  score += gap <= 6 ? 15 : gap <= 10 ? 5 : -10;
  if (boxedIn && (ctx.pers === 'coloniser' || ctx.pers === 'warlord')) score += 25;
  // someone running away with the game makes enemies of everyone
  const shareOfGalaxy = theirColonies / Math.max(1, ctx.totalSystems);
  if (shareOfGalaxy >= 0.33) score += 45;
  else if (shareOfGalaxy >= 0.25) score += 20;
  // long games grow restless (except for turtles)
  if (ctx.pers !== 'turtle') score += Math.max(0, Math.min(25, (ctx.turn - 110) / 5));
  if (state.players[rival]?.isHuman) score = score > 0 ? score * ctx.aggression : score / Math.max(0.3, ctx.aggression);
  return score;
}

export const WAR_THRESHOLD = 40;

export function runDiplomacy(ctx: Ctx): void {
  const { state, pid, mem, prof } = ctx;
  const d = mem.diplo;
  const myStrength = playerStrength(state, pid);
  const colonies = ctx.mySystems.length;

  // bookkeeping for wars in progress
  for (const e of ctx.enemies) {
    // a war we find ourselves in without having declared it was forced on us
    const w = (mem.wars[e] ??= { since: ctx.turn, lastProgress: ctx.turn, lost: 0, taken: 0, defensive: true });
    if (colonies > mem.colonies) { w.lastProgress = ctx.turn; w.taken += colonies - mem.colonies; }
    if (colonies < mem.colonies) w.lost += mem.colonies - colonies;
  }
  for (const k in mem.wars) if (!ctx.enemies.includes(Number(k))) delete mem.wars[k];
  mem.colonies = colonies;

  // ── peace ──
  for (const e of ctx.enemies) {
    if (!hasContact(state, pid, e)) continue;
    const w = mem.wars[e];
    const warTurns = turnsInStatus(state, pid, e);
    if (warTurns < MIN_WAR_TURNS) continue;
    if (ctx.turn - (d.lastPeace[e] ?? -99) < PROPOSAL_COOLDOWN + 2) continue;
    const theirs = Math.max(20, knownStrength(ctx, e));
    const losing = myStrength < theirs * 0.7 || (w && w.lost >= 2 && w.lost > w.taken);
    const stalled = !!w && ctx.turn - w.lastProgress >= prof.warPatience && warTurns >= prof.warPatience;
    const overstretched = ctx.enemies.length > prof.maxWars;
    const winning = !!w && w.taken > w.lost && myStrength > theirs * 1.2;
    if ((losing || stalled || overstretched) && !winning) {
      d.lastPeace[e] = ctx.turn;
      mem.counters.peaceOffers += 1;
      aiPropose(state, pid, e, 'peace');
    }
  }

  // ── war ──
  const earliest = (prof.earliestWar + ctx.beh.warDelay);
  const wars = ctx.enemies.length;
  let warships = 0;
  for (const id in state.ships) {
    const ship = state.ships[id];
    if (ship.owner !== pid) continue;
    const st = designStats(ctx, ship.designId);
    if (st && st.weapons.length > 0 && st.hullId !== 'scout') warships++;
  }
  // early on nobody fights on two fronts
  const maxWars = ctx.turn < 70 ? 1 : prof.maxWars;
  let boxedIn: boolean | null = null;
  // nobody starts a war without a real task force (plus something to leave at home)
  if (wars < maxWars && warships >= ctx.beh.minTaskForce + 2 && ctx.turn - d.lastWar >= 10) {
    let target: PlayerId | null = null;
    let best = WAR_THRESHOLD;
    for (const r of ctx.contacts) {
      if (ctx.enemies.includes(r) || !hasContact(state, pid, r)) continue;
      const human = !!state.players[r]?.isHuman;
      const first = human ? earliest / Math.max(0.5, ctx.aggression) : earliest;
      if (ctx.turn < first) continue;
      // fresh from a war with them: give the peace a chance
      if (getStatus(state, pid, r) === 'peace' && turnsInStatus(state, pid, r) < 12 && ctx.turn > 14) continue;
      boxedIn ??= openOutpostTargets(ctx).length === 0;
      let score = warDesire(ctx, r, myStrength, boxedIn);
      const status = getStatus(state, pid, r);
      if (status === 'pact') score -= 15; // pacts are honoured unless we really want this
      if (score >= best) { best = score; target = r; }
    }
    if (target !== null) {
      const status = getStatus(state, pid, target);
      if (status === 'pact') {
        // end the pact cleanly first, and only once it has run its minimum term
        if (turnsInStatus(state, pid, target) >= PACT_MIN_TURNS) {
          cancelPact(state, pid, target);
          d.pactCancelled[target] = ctx.turn;
        }
      } else if (ctx.turn - (d.pactCancelled[target] ?? -99) >= 5 && chance(state, 0.3)) {
        declareWar(state, pid, target);
        d.lastWar = ctx.turn;
        mem.counters.warsDeclared += 1;
        mem.wars[target] = { since: ctx.turn, lastProgress: ctx.turn, lost: 0, taken: 0 };
        if (!ctx.enemies.includes(target)) ctx.enemies.push(target);
      }
    }
  }

  // ── pacts ──
  for (const r of ctx.contacts) {
    if (getStatus(state, pid, r) !== 'peace' || !hasContact(state, pid, r)) continue;
    if (ctx.turn - (d.lastPact[r] ?? -99) < PROPOSAL_COOLDOWN + 7) continue;
    if (ctx.turn - (d.pactCancelled[r] ?? -99) < 30) continue;
    if (turnsInStatus(state, pid, r) < 8) continue;
    const att = getAttitude(state, pid, r);
    // someone already fighting wants quiet flanks
    const need = prof.pactAttitude - (ctx.enemies.length > 0 ? 15 : 0);
    if (att < need) continue;
    boxedIn ??= openOutpostTargets(ctx).length === 0;
    if (warDesire(ctx, r, myStrength, boxedIn) >= WAR_THRESHOLD - 15) continue;
    d.lastPact[r] = ctx.turn;
    mem.counters.pactOffers += 1;
    aiPropose(state, pid, r, 'pact');
  }
}
