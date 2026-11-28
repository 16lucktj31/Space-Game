/** Colony management: build queues, expansion, fleet size against income, rush-buying, the Dyson Sphere. */
import { BUILDINGS, PROJECTS } from '../data/buildings';
import {
  bankruptTurns, buildOptions, colonyYields, countBuilding, enqueue, hasBuiltProject, hasShipyard, maxBuildingSlots, moveQueueItem, playerIncome, rushCost,
  rushItem,
} from '../economy';
import { distance } from '../hex';
import { disbandShip } from '../movement';
import type { Id, ShipDesign, StarSystem } from '../types';
import { designStats, fleetKind, myFleets, refreshMySystems, type Ctx } from './context';
import { roleDesign } from './design';
import { enemyPowerNear, knownFleetPower } from './intel';
import type { DesignRole } from './memory';
import { openOutpostTargets } from './military';

interface Census {
  scouts: number;
  outposts: number;
  idleOutposts: number;
  warships: number;
  warPower: number;
  shipUpkeep: number;
  byDesign: Record<Id, number>;
  queued: { scouts: number; outposts: number; warships: number; upkeep: number; byDesign: Record<Id, number> };
}

function census(ctx: Ctx): Census {
  const c: Census = {
    scouts: 0, outposts: 0, idleOutposts: 0, warships: 0, warPower: 0, shipUpkeep: 0, byDesign: {},
    queued: { scouts: 0, outposts: 0, warships: 0, upkeep: 0, byDesign: {} },
  };
  for (const id in ctx.state.ships) {
    const ship = ctx.state.ships[id];
    if (ship.owner !== ctx.pid) continue;
    const st = designStats(ctx, ship.designId);
    if (!st) continue;
    c.shipUpkeep += st.upkeep;
    if (st.canColonise) c.outposts++;
    else if (st.hullId === 'scout') c.scouts++;
    else { c.warships++; c.warPower += st.power; c.byDesign[ship.designId] = (c.byDesign[ship.designId] ?? 0) + 1; }
  }
  for (const f of myFleets(ctx)) {
    if (fleetKind(ctx, f) !== 'outpost') continue;
    const r = ctx.mem.roles[f.id];
    if (!r || r.task !== 'settle') c.idleOutposts += 1;
  }
  for (const s of ctx.mySystems) {
    for (const q of s.colony?.queue ?? []) {
      if (q.kind !== 'ship') continue;
      const st = designStats(ctx, q.ref);
      if (!st) continue;
      c.queued.upkeep += st.upkeep;
      if (st.canColonise) c.queued.outposts++;
      else if (st.hullId === 'scout') c.queued.scouts++;
      else { c.queued.warships++; c.queued.byDesign[q.ref] = (c.queued.byDesign[q.ref] ?? 0) + 1; }
    }
  }
  return c;
}

/** Distance from one of our colonies to the nearest known foreign colony. */
function borderDistance(ctx: Ctx, s: StarSystem): number {
  let best = 40;
  for (const k of ctx.known) {
    if (k.owner === null || k.owner === ctx.pid) continue;
    let d = distance(s.hex, k.sys.hex);
    if (ctx.enemies.includes(k.owner)) d *= 0.6;
    if (d < best) best = d;
  }
  return best;
}

function isWarship(ctx: Ctx, designId: string): boolean {
  const st = designStats(ctx, designId);
  return !!st && st.weapons.length > 0 && st.hullId !== 'scout';
}

/** The cheapest current warship design (for filling the ranks quickly). */
function cheapestWarship(ctx: Ctx): ShipDesign | null {
  let best: ShipDesign | null = null;
  let cost = Infinity;
  for (const role of ['line', 'escort', 'strike'] as DesignRole[]) {
    const d = roleDesign(ctx, role);
    const st = d ? designStats(ctx, d.id) : null;
    if (d && st && st.cost < cost) { cost = st.cost; best = d; }
  }
  return best;
}

const ROLE_MIX: Record<DesignRole, number> = { line: 0.42, escort: 0.28, strike: 0.15, carrier: 0.15 };

/** Which warship design to lay down next, given what we already have, and what this colony can afford. */
function pickWarship(ctx: Ctx, c: Census, production: number): ShipDesign | null {
  const options: { role: DesignRole; d: ShipDesign; have: number }[] = [];
  let total = 0;
  for (const role of Object.keys(ROLE_MIX) as DesignRole[]) {
    const d = roleDesign(ctx, role);
    if (!d) continue;
    const have = (c.byDesign[d.id] ?? 0) + (c.queued.byDesign[d.id] ?? 0);
    options.push({ role, d, have });
    total += have;
  }
  const fallback = ctx.me.designs.find((d) => d.id === `p${ctx.pid}-frigate` && !d.retired) ?? null;
  if (options.length === 0) return fallback;
  let share = 0;
  for (const o of options) share += ROLE_MIX[o.role];
  options.sort((a, b) => (a.have / Math.max(1, total) - ROLE_MIX[a.role] / share) - (b.have / Math.max(1, total) - ROLE_MIX[b.role] / share));
  const maxCost = Math.max(220, production * 25);
  for (const o of options) {
    const st = designStats(ctx, o.d.id);
    if (st && st.cost <= maxCost) return o.d;
  }
  // nothing affordable here: the cheapest thing we have
  let cheapest: ShipDesign | null = fallback;
  let cost = fallback ? designStats(ctx, fallback.id)?.cost ?? Infinity : Infinity;
  for (const o of options) {
    const st = designStats(ctx, o.d.id);
    if (st && st.cost < cost) { cost = st.cost; cheapest = o.d; }
  }
  return cheapest;
}

export function runEconomy(ctx: Ctx): void {
  const { state, pid, me, mem, prof } = ctx;
  refreshMySystems(ctx);
  if (ctx.mySystems.length === 0) return;
  let income = playerIncome(state, pid);
  const c = census(ctx);
  const atWar = ctx.enemies.length > 0;

  // ── bankruptcy: shed what we can least use before the engine scraps our most expensive ship ──
  if (income.net < 0 && (me.credits < -income.net * 2 || bankruptTurns(state, pid) > 0)) {
    let guard = 3;
    while (income.net < 0 && guard-- > 0) {
      const victim = scrapCandidate(ctx, c);
      if (!victim) break;
      disbandShip(state, victim);
      mem.counters.scrapped += 1;
      income = playerIncome(state, pid);
    }
  }
  // outpost ships that have had nowhere to go for a long time are paid off
  for (const f of myFleets(ctx)) {
    const r = mem.roles[f.id];
    if (r?.kind === 'outpost' && r.task === 'wait' && ctx.turn - r.turn >= 12) {
      for (const sid of [...f.shipIds]) { disbandShip(state, sid); mem.counters.scrapped += 1; }
      delete mem.roles[f.id];
      c.outposts = Math.max(0, c.outposts - 1);
      c.idleOutposts = Math.max(0, c.idleOutposts - 1);
    }
  }
  const net = income.net;
  const poor = net < 0 && me.credits < 80;

  // ── threat picture ──
  const threatened: Record<Id, number> = {};
  let anyThreat = false;
  for (const s of ctx.mySystems) {
    const p = enemyPowerNear(ctx, s.hex, 4, 3);
    if (p > 0) { threatened[s.id] = p; anyThreat = true; }
  }
  let rivalPower = 0;
  for (const r of ctx.contacts) rivalPower = Math.max(rivalPower, knownFleetPower(ctx, r));

  // ── what the empire wants built ──
  const open = openOutpostTargets(ctx).length;
  let wantOutposts = poor ? 0 : Math.min(open - c.idleOutposts - c.queued.outposts, prof.maxOutposts - c.outposts - c.queued.outposts);
  if (anyThreat && ctx.pers !== 'coloniser') wantOutposts = Math.min(wantOutposts, 1);

  let exploredCount = 0;
  for (const k in me.explored) if (me.explored[k]) exploredCount++;
  const tiles = Object.keys(state.tiles).length || 1;
  const scoutTarget = exploredCount / tiles < 0.9 ? prof.scouts : 1;
  let wantScouts = poor ? 0 : Math.min(1 - c.queued.scouts, scoutTarget - c.scouts - c.queued.scouts);

  // ── how big a fleet do we want? It grows with the game; personality and war scale it ──
  let fleetTarget = (3 + ctx.turn * 0.19) * prof.fleetSize;
  if (atWar || anyThreat) fleetTarget *= 1.2;
  if (rivalPower > c.warPower * 1.2) fleetTarget *= 1.1;
  if (ctx.turn < 12 && !atWar && !anyThreat) fleetTarget = Math.min(fleetTarget, 1); // expansion first
  fleetTarget = Math.max(prof.minWarships, Math.min(45, Math.round(fleetTarget)));
  // hulls still on the slips count for half: they may be many turns away
  const fleetNow = (): number => c.warships + 0.5 * c.queued.warships;
  /** set when we want more ships but cannot pay their upkeep: time for trade hubs */
  let incomeBottleneck = false;
  const canAffordShip = (upkeep: number): boolean => {
    if (fleetNow() >= fleetTarget) return false;
    const after = net - c.queued.upkeep - upkeep;
    const ok = !poor && (after >= (atWar || anyThreat ? -1 : 0.5) || me.credits > 200 + 60 * Math.max(0, -after));
    if (!ok) incomeBottleneck = true;
    return ok;
  };
  // probe once so building choices know about the bottleneck before any yard is visited
  if (fleetNow() < fleetTarget && (poor || net - c.queued.upkeep - 1.5 < 0.5) && me.credits < 200) incomeBottleneck = true;

  // ── the Dyson Sphere ──
  const dysonUnlocked = me.unlockedProjects.includes('dyson_sphere') && !hasBuiltProject(state, pid, 'dyson_sphere');
  let dysonAt: Id | null = null;
  for (const s of ctx.mySystems) if (s.colony?.queue.some((q) => q.kind === 'project')) dysonAt = s.id;
  const yields: Record<Id, ReturnType<typeof colonyYields>> = {};
  for (const s of ctx.mySystems) yields[s.id] = colonyYields(state, s.id);
  if (dysonUnlocked && !dysonAt && PROJECTS.dyson_sphere) {
    let best: StarSystem | null = null;
    for (const s of ctx.mySystems) {
      if (threatened[s.id] && ctx.mySystems.length > 1) continue;
      if (!best || yields[s.id].production > yields[best.id].production) best = s;
    }
    best ??= ctx.mySystems[0];
    if (enqueue(state, best.id, 'project', 'dyson_sphere')) {
      dysonAt = best.id;
      const q = best.colony!.queue;
      const item = q[q.length - 1];
      for (let i = q.length - 1; i > 0; i--) moveQueueItem(state, best.id, item.id, -1);
    }
  }

  // ── shipyards wanted ──
  let yards = 0;
  for (const s of ctx.mySystems) if (countBuilding(s, 'shipyard', true) > 0) yards++;
  const yardsWanted = 1 + Math.floor(ctx.mySystems.length / 2);

  const order = [...ctx.mySystems].sort((a, b) => yields[b.id].production - yields[a.id].production || (a.id < b.id ? -1 : 1));
  const fillQueues = (): void => {
  for (const s of order) {
    const colony = s.colony;
    if (!colony) continue;
    const y = yields[s.id];
    const yard = hasShipyard(s);
    const threat = threatened[s.id] ?? 0;
    const border = borderDistance(ctx, s);
    let guard = 4;
    // a yard busy with an outpost or scout still lays down a warship behind it (credits may buy it out early)
    if (yard && dysonAt !== s.id && ctx.turn >= 12 && colony.queue.length >= 2 && colony.queue.length < 4
      && !colony.queue.some((q) => q.kind === 'ship' && isWarship(ctx, q.ref))) {
      const d = pickWarship(ctx, c, y.production);
      const st = d ? designStats(ctx, d.id) : null;
      if (d && st && canAffordShip(st.upkeep) && enqueue(state, s.id, 'ship', d.id)) {
        c.queued.warships++; c.queued.upkeep += st.upkeep; c.queued.byDesign[d.id] = (c.queued.byDesign[d.id] ?? 0) + 1;
      }
    }
    while (colony.queue.length < 2 && guard-- > 0) {
      // well under strength: yards build ships back to back
      const underStrength = (atWar || fleetNow() < fleetTarget * 0.8) && !poor && ctx.turn >= 12;
      // a developed yard builds nothing but ships while the fleet is short; a young one alternates ship / building
      const developed = colony.buildings.length >= 5 || fleetNow() < fleetTarget * 0.5;
      const shipQueued = colony.queue.some((q) => q.kind === 'ship')
        && !(underStrength && developed && colony.queue.length === 1 && colony.queue[0].kind === 'ship');
      let done = false;

      // ships (one at a time per yard; the Dyson colony builds nothing else that costs real production)
      if (yard && !shipQueued && dysonAt !== s.id) {
        // war, danger, or simply no fleet to speak of while a colony ship is already on its way
        const warFirst = atWar || anyThreat || (ctx.turn >= 12 && fleetNow() < fleetTarget * 0.5 && c.outposts + c.queued.outposts > 0);
        const tryWar = (): boolean => {
          const d = pickWarship(ctx, c, y.production);
          const st = d ? designStats(ctx, d.id) : null;
          if (!d || !st || !canAffordShip(st.upkeep)) return false;
          if (c.warships + c.queued.warships >= prof.minWarships && ctx.turn < 12 && !warFirst) return false;
          if (!enqueue(state, s.id, 'ship', d.id)) return false;
          c.queued.warships++; c.queued.upkeep += st.upkeep; c.queued.byDesign[d.id] = (c.queued.byDesign[d.id] ?? 0) + 1;
          return true;
        };
        const tryOutpost = (): boolean => {
          if (wantOutposts <= 0 || !enqueue(state, s.id, 'ship', `p${pid}-outpost`)) return false;
          wantOutposts--; c.queued.outposts++; c.queued.upkeep += 1;
          return true;
        };
        const tryScout = (): boolean => {
          if (wantScouts <= 0 || !enqueue(state, s.id, 'ship', `p${pid}-scout`)) return false;
          wantScouts--; c.queued.scouts++; c.queued.upkeep += 1;
          return true;
        };
        done = warFirst ? tryWar() || tryOutpost() || tryScout() : tryOutpost() || tryScout() || tryWar();
        if (done && (threat > 0 || ((warFirst || underStrength) && colony.queue.length === 2 && colony.queue[0].kind === 'building' && colony.queue[0].progress === 0))) {
          const item = colony.queue[colony.queue.length - 1];
          moveQueueItem(state, s.id, item.id, -1);
        }
      }
      if (done) continue;

      // buildings
      const pick = pickBuilding(ctx, s, y, net, threat, border, yards < yardsWanted, yards === 0, dysonAt === s.id, incomeBottleneck, c.warships < fleetTarget * 0.8);
      if (pick && enqueue(state, s.id, 'building', pick)) {
        if (pick === 'shipyard') yards++;
        // production buildings pay for themselves well before a megaproject finishes
        if (dysonAt === s.id && (pick === 'mine' || pick === 'orbital_foundry')) {
          const q = colony.queue;
          const item = q[q.length - 1];
          for (let i = q.length - 1; i > 0; i--) moveQueueItem(state, s.id, item.id, -1);
        }
        continue;
      }
      break;
    }
  }
  };
  fillQueues();

  // ── surplus credits become warships: order one at a yard and pay for it outright ──
  if (ctx.turn >= 10) {
    const yardsBest = order.filter((s) => hasShipyard(s));
    for (let n = 0; n < 2 && yardsBest.length > 0; n++) {
      // far below strength: numbers first, so nothing extravagant
      const d = c.warships < fleetTarget * 0.5 ? cheapestWarship(ctx) ?? pickWarship(ctx, c, 8) : pickWarship(ctx, c, 99);
      const st = d ? designStats(ctx, d.id) : null;
      if (!d || !st || !canAffordShip(st.upkeep)) break;
      const inc = playerIncome(state, pid);
      const reserve = inc.net >= 5 ? 20 : 60;
      if (me.credits - reserve < st.cost * 2) break;
      // deliver where the fleet gathers if we can: the yard nearest a front, else the best yard
      let yard = yardsBest[0];
      let bestD = Infinity;
      for (const s of yardsBest) {
        const dist = borderDistance(ctx, s) + (threatened[s.id] ? -10 : 0);
        if (dist < bestD) { bestD = dist; yard = s; }
      }
      if (!enqueue(state, yard.id, 'ship', d.id)) break;
      const q = yard.colony!.queue;
      const item = q[q.length - 1];
      if (!rushItem(state, yard.id, item.id)) { q.pop(); break; }
      mem.counters.rushes += 1;
      c.warships++; c.byDesign[d.id] = (c.byDesign[d.id] ?? 0) + 1; c.shipUpkeep += st.upkeep;
    }
  }

  runRush(ctx, threatened, c.warships < fleetTarget ? (c.warships < fleetTarget * 0.6 ? 2 : 1) : atWar ? 1 : 0);
  // buying things out may have emptied queues: never leave one idle
  fillQueues();

}

function pickBuilding(
  ctx: Ctx, s: StarSystem, y: { credits: number; production: number; research: number }, net: number, threat: number,
  border: number, wantYard: boolean, noYards: boolean, dysonHere: boolean, incomeBottleneck: boolean, shortOfShips: boolean,
): string | null {
  const { prof } = ctx;
  const opts = buildOptions(ctx.state, s.id);
  const creditNeed = net < 0 ? 3 : incomeBottleneck ? 2.4 : net < 4 ? 1.8 : shortOfShips ? 1.6 : net > 40 ? 0.6 : 1;
  const frugal = net < 1 ? 0.4 : 1;
  const hubYield = BUILDINGS.trade_hub?.yields?.credits ?? 5;
  let best: string | null = null;
  let bestScore = 0.4;
  // how many platforms this colony should end up with — slots are kept free for them
  const atWar = ctx.enemies.length > 0;
  const front = atWar && border <= 5;
  let wantPlat = border <= 7 ? prof.borderPlatforms : prof.platforms;
  if (s.colony?.isCapital) wantPlat = Math.max(wantPlat, ctx.pers === 'turtle' ? 3 : 1);
  if (front) wantPlat = Math.max(wantPlat, ctx.pers === 'turtle' ? 3 : 2);
  if (threat > 0) wantPlat = Math.max(wantPlat, 2);
  const havePlat = countBuilding(s, 'defence_platform', true);
  const queuedBuildings = s.colony?.queue.filter((q) => q.kind === 'building').length ?? 0;
  const freeSlots = maxBuildingSlots(ctx.state, s) - (s.colony?.buildings.length ?? 0) - queuedBuildings;
  const reserved = Math.max(0, Math.min(wantPlat, 3) - havePlat);
  // a faction aiming for the Dyson Sphere turns its capital into a forge world ahead of time
  const forge = prof.dysonPull >= 2 && !!s.colony?.isCapital;
  const platformsKnown = ctx.me.unlockedBuildings.includes('defence_platform');
  for (const o of opts) {
    if (o.kind !== 'building' || !o.available) continue;
    // slots kept for platforms — but never at the price of going broke
    const solvent = o.ref === 'trade_hub' && net < 2;
    if (o.ref !== 'defence_platform' && o.ref !== 'shipyard' && !solvent && platformsKnown && freeSlots <= reserved) continue;
    const have = countBuilding(s, o.ref, true);
    const dim = 1 / (1 + 0.45 * have);
    let score = 0;
    switch (o.ref) {
      case 'mine':
        // production first, whoever you are: a mine repays itself in ~17 turns and everything else is built with it
        score = y.production < (ctx.pers === 'scientist' ? 5 : 8)
          ? 3 * prof.wProduction * 2.4 * (net < -2 ? 0.4 : 1)
          : 3 * prof.wProduction * (dysonHere || forge ? 2 : 1) * dim * frugal;
        break;
      case 'research_lab':
        // a research-minded faction keeps stacking labs; others get diminishing returns
        score = 3 * prof.wResearch * (prof.wResearch >= 2 ? 1 / (1 + 0.2 * have) : dim) * frugal;
        break;
      case 'trade_hub':
        score = 0.55 * hubYield * prof.wCredits * creditNeed * dim;
        break;
      case 'shipyard':
        score = noYards ? 50 : wantYard && y.production >= 4 ? 6 : 0;
        break;
      case 'defence_platform': {
        let want = wantPlat;
        if (ctx.turn < 15 && threat <= 0 && !atWar) want = 0;
        if (net < 0 && !(threat > 0 && have === 0)) want = 0; // cannot pay for what we have
        if (have < want) {
          const capital = s.colony?.isCapital && have === 0 && ctx.turn >= 20 ? 2 : 1;
          score = threat > 0 ? 30 : front ? 9 / (1 + 0.4 * have) : net >= 2 ? ((ctx.pers === 'turtle' ? 7 : 5.2) * capital) / (1 + 0.5 * have) : 0;
        }
        break;
      }
      case 'sensor_array':
        score = net > 8 && border <= 8 && s.colony?.isCapital ? 1.5 : 0;
        break;
      case 'orbital_foundry':
        score = y.production >= 8 ? 0.3 * y.production * prof.wProduction * (dysonHere || forge ? 2 : 1) * frugal : 0;
        break;
      case 'research_institute':
        score = y.research >= 8 ? 0.3 * y.research * prof.wResearch * frugal : 0;
        break;
      case 'stock_exchange':
        score = y.credits >= 8 ? 0.3 * y.credits * 0.55 * prof.wCredits * creditNeed : 0;
        break;
      default:
        score = 0;
    }
    if (score > bestScore) { bestScore = score; best = o.ref; }
  }
  return best;
}

/** The ship whose loss hurts least: surplus scouts, waiting outpost ships, then the weakest warship per upkeep. */
function scrapCandidate(ctx: Ctx, c: Census): Id | null {
  let scout: Id | null = null;
  let outpost: Id | null = null;
  let worst: Id | null = null;
  let worstValue = Infinity;
  for (const id in ctx.state.ships) {
    const ship = ctx.state.ships[id];
    if (ship.owner !== ctx.pid) continue;
    const st = designStats(ctx, ship.designId);
    if (!st) continue;
    if (st.canColonise) { if (ctx.mem.roles[ship.fleetId]?.task !== 'settle') outpost ??= id; continue; }
    if (st.hullId === 'scout') { scout ??= id; continue; }
    const value = st.power / Math.max(1, st.upkeep);
    if (value < worstValue) { worstValue = value; worst = id; }
  }
  if (scout && c.scouts > 1) { c.scouts--; return scout; }
  if (outpost) { c.outposts--; return outpost; }
  if (worst && c.warships > 1) { c.warships--; return worst; }
  if (scout && c.scouts > 0) { c.scouts--; return scout; }
  return null;
}

/** Spend spare credits finishing the things that matter most right now — above all, warships when the fleet is short. */
function runRush(ctx: Ctx, threatened: Record<Id, number>, wantShips: number): void {
  const { state, me, pid } = ctx;
  for (let n = 0; n < 4; n++) {
    const income = playerIncome(state, pid);
    const reserve = income.net >= 5 ? 15 : income.net >= 0 ? 40 : 60 + 5 * -income.net;
    const spare = me.credits - reserve;
    if (spare <= 0) return;
    let best: { sys: Id; item: Id; cost: number } | null = null;
    let bestPrio = 0;
    for (const s of ctx.mySystems) {
      const queue = s.colony?.queue ?? [];
      const prod = colonyYields(state, s.id).production;
      for (let qi = 0; qi < queue.length; qi++) {
        const item = queue[qi];
        if (item.kind === 'project') continue;
        const st = item.kind === 'ship' ? designStats(ctx, item.ref) : null;
        const warship = !!st && st.weapons.length > 0 && st.hullId !== 'scout';
        // only the head of a queue is worth buying out — except warships, which are bought wherever they wait
        if (qi > 0 && !warship) continue;
        const cost = rushCost(state, s.id, item.id);
        if (!(cost > 0) || !Number.isFinite(cost)) continue;
        const turnsLeft = prod > 0 ? (item.cost - item.progress) / prod : 99;
        if (qi === 0 && turnsLeft <= 1.01) continue;
        let prio = 0;
        if (threatened[s.id] && (item.ref === 'defence_platform' || warship)) prio = 100;
        else if (item.ref === 'defence_platform' && ctx.enemies.length > 0) prio = 68;
        else if (item.ref === 'defence_platform' && income.net > 30) prio = 47;
        else if (ctx.prof.wResearch >= 2 && (item.ref === 'research_lab' || item.ref === 'research_institute')) prio = 52; // credits into science
        else if (st?.canColonise && ctx.turn < 80) prio = ctx.pers === 'coloniser' ? 80 : ctx.pers === 'scientist' ? 70 : wantShips > 1 ? 58 : 60;
        else if (item.kind === 'building' && prod < 3) prio = 72; // a colony that cannot build anything by itself
        else if (item.kind === 'building' && prod < 5) prio = item.ref === 'trade_hub' && income.net < 3 ? 70 : 50;
        else if (item.kind === 'building' && item.ref === 'trade_hub' && income.net < 3) prio = 48;
        else if (wantShips > 0 && warship && income.net - (st?.upkeep ?? 0) >= -1) prio = wantShips > 1 ? 66 : 45;
        else if (turnsLeft > 3 && me.credits > reserve + 60) prio = 20;
        // short of ships: credits are being saved for hulls, not spent on conveniences
        if (wantShips > 0 && prio < 45) continue;
        if (prio <= 0) continue;
        prio += Math.min(9, turnsLeft / 3) - cost / 1000;
        if (warship) prio += Math.max(-8, (300 - cost) / 25); // the cheapest hull first: numbers matter
        // an unaffordable warship at the top of the list means: save up for it (emergencies excepted)
        if (cost > spare && !(warship && wantShips > 1 && prio > bestPrio)) continue;
        if (prio > bestPrio) { bestPrio = prio; best = { sys: s.id, item: item.id, cost }; }
      }
    }
    if (!best || best.cost > spare) return;
    if (!rushItem(state, best.sys, best.item)) return;
    ctx.mem.counters.rushes += 1;
  }
}
