/**
 * Fleet orders: scouts explore, outpost ships settle, warships garrison / rally / defend / attack.
 * All knowledge of other players comes from ctx.known (explored systems + systemIntel), ctx.foreign
 * (visible fleets) and remembered sightings.
 */
import { hasShipyard, maxBuildingSlots, platformCount } from '../economy';
import { distance, key } from '../hex';
import { canClaim, claimSystem, mergeFleets, pendingBattleOf } from '../movement';
import { systemAt } from '../state';
import type { Fleet, Hex, Id, PlayerId, StarSystem } from '../types';
import {
  designStats, distToMine, fleetArmed, fleetHealth, fleetKind, fleetPow, flood, hexAt, idxOf, inGrid, myFleets, pathCost, refreshMySystems, travel,
  type Ctx, type KnownSystem,
} from './context';
import { estimateDefence } from './intel';
import type { FleetRole } from './memory';

const hexDist = (q: number, r: number, h: Hex): number => (Math.abs(q - h.q) + Math.abs(r - h.r) + Math.abs(q + r - h.q - h.r)) / 2;

function setRole(ctx: Ctx, fleet: Fleet, role: Omit<FleetRole, 'turn'>): FleetRole {
  const old = ctx.mem.roles[fleet.id];
  const same = !!old && old.kind === role.kind && old.task === role.task && old.target === role.target && old.sys === role.sys;
  const next: FleetRole = { ...role, turn: same ? old.turn : ctx.turn };
  ctx.mem.roles[fleet.id] = next;
  return next;
}

// ───────────────────────────── outposts ─────────────────────────────

/** How much we would like to own an unclaimed system. */
export function systemValue(ctx: Ctx, sys: StarSystem): number {
  let v = 0;
  for (const p of sys.planets) v += p.yields.credits + p.yields.production + p.yields.research;
  return v + 2 * maxBuildingSlots(ctx.state, { ...sys, owner: null });
}

/** Known unclaimed systems nobody of ours is heading for, reachable from our territory. */
export function openOutpostTargets(ctx: Ctx): KnownSystem[] {
  const taken: Record<string, 1> = {};
  for (const id in ctx.mem.roles) {
    const r = ctx.mem.roles[id];
    if (r.kind === 'outpost' && r.sys && ctx.state.fleets[id]) taken[r.sys] = 1;
  }
  const out: KnownSystem[] = [];
  const home = ctx.state.systems[ctx.me.capitalSystemId ?? ''] ?? ctx.mySystems[0];
  if (!home) return out;
  for (const k of ctx.known) {
    if (k.owner !== null || taken[k.sys.id]) continue;
    if (distToMine(ctx, k.sys.hex) > 12) continue;
    if (!(pathCost(ctx, 'safe', home.hex, k.sys.hex) < 60)) continue;
    out.push(k);
  }
  return out;
}

function runOutposts(ctx: Ctx, fleets: Fleet[]): void {
  const { state, mem } = ctx;
  const taken: Record<string, Id> = {};
  for (const f of fleets) {
    const r = mem.roles[f.id];
    if (r?.kind === 'outpost' && r.sys) {
      const k = ctx.known.find((x) => x.sys.id === r.sys);
      if (k && k.owner === null && !taken[r.sys]) taken[r.sys] = f.id;
      else delete mem.roles[f.id];
    }
  }
  for (const f of fleets) {
    if (!state.fleets[f.id] || pendingBattleOf(state, f.id)) continue;
    // sitting on a free system: take it
    const here = systemAt(state, f.hex);
    if (here && here.owner === null && canClaim(state, f.id)) {
      if (claimSystem(state, f.id)) { refreshMySystems(ctx); delete mem.roles[f.id]; continue; }
    }
    let role = mem.roles[f.id];
    if (!role || role.kind !== 'outpost' || !role.sys) {
      let best: KnownSystem | null = null;
      let bestScore = -Infinity;
      for (const k of ctx.known) {
        if (k.owner !== null || taken[k.sys.id]) continue;
        const cost = pathCost(ctx, 'safe', f.hex, k.sys.hex);
        if (!(cost < 80)) continue;
        let score = systemValue(ctx, k.sys) - 1.3 * cost - 0.6 * distToMine(ctx, k.sys.hex);
        if (hostileNear(ctx, k.sys.hex, 3) > 0) score -= 25;
        if (score > bestScore) { bestScore = score; best = k; }
      }
      if (best) {
        taken[best.sys.id] = f.id;
        role = setRole(ctx, f, { kind: 'outpost', task: 'settle', sys: best.sys.id, target: key(best.sys.hex) });
      } else {
        role = setRole(ctx, f, { kind: 'outpost', task: 'wait' });
      }
    }
    if (role.task === 'settle' && role.sys) {
      const sys = state.systems[role.sys];
      if (!sys) { delete mem.roles[f.id]; continue; }
      // an enemy is sitting on the way in: wait a turn rather than deliver the ship to them
      if (hostileNear(ctx, sys.hex, 2) > 0 && distance(f.hex, sys.hex) <= 4) continue;
      const res = travel(ctx, f, sys.hex, 'safe');
      if (res === 'arrived' && state.fleets[f.id] && canClaim(state, f.id)) {
        if (claimSystem(state, f.id)) { refreshMySystems(ctx); delete mem.roles[f.id]; }
      } else if (res === 'blocked') {
        delete mem.roles[f.id];
      }
    } else {
      const home = nearestOwn(ctx, f.hex);
      if (home) travel(ctx, f, home.hex, 'safe');
    }
  }
}

// ───────────────────────────── scouts ─────────────────────────────

function runScouts(ctx: Ctx, fleets: Fleet[]): void {
  const { state, mem, me } = ctx;
  if (fleets.length === 0) return;
  const unexplored: number[] = [];
  for (const k in state.tiles) {
    if (me.explored[k]) continue;
    const t = state.tiles[k];
    unexplored.push(idxOf(ctx, t));
  }
  const chosen: Hex[] = [];
  const usedSys: Record<string, 1> = {};
  // scouts that already have a goal announce it first so the others spread out
  for (const f of fleets) {
    const r = mem.roles[f.id];
    if (r?.kind === 'scout' && r.task === 'explore' && r.target && !me.explored[r.target]) {
      const [q, rr] = r.target.split(',').map(Number);
      chosen.push({ q, r: rr });
    }
  }
  for (const f of fleets) {
    if (!state.fleets[f.id] || pendingBattleOf(state, f.id)) continue;
    let role = mem.roles[f.id];
    let target: Hex | null = null;
    let stopBefore = 0;

    if (role?.kind === 'scout' && role.task === 'explore' && role.target && !me.explored[role.target]) {
      const [q, r] = role.target.split(',').map(Number);
      if (pathCost(ctx, 'safe', f.hex, { q, r }) < Infinity) target = { q, r };
    }
    if (!target && unexplored.length > 0) {
      const fl = flood(ctx, 'safe', f.hex);
      let best = -1;
      let bestScore = Infinity;
      for (const i of unexplored) {
        const d = fl.dist[i];
        if (!(d < Infinity) || ctx.pull[i]) continue;
        const h = hexAt(ctx, i);
        let score = d;
        for (const c of chosen) {
          const cd = distance(c, h);
          if (cd < 7) score += (7 - cd) * 2.5;
        }
        if (score < bestScore) { bestScore = score; best = i; }
      }
      if (best >= 0) {
        target = hexAt(ctx, best);
        chosen.push(target);
        role = setRole(ctx, f, { kind: 'scout', task: 'explore', target: key(target) });
      }
    }
    if (!target) {
      // nothing left to discover: refresh old intel (bold personalities, or anyone at war) or stand picket
      const roam = ctx.pers === 'warlord' || ctx.pers === 'coloniser' || ctx.enemies.length > 0;
      let bestK: KnownSystem | null = null;
      let bestScore = 0;
      if (roam) {
        for (const k of ctx.known) {
          if (k.owner === ctx.pid || usedSys[k.sys.id]) continue;
          const age = ctx.turn - k.turn;
          if (age < 10) continue;
          const d = distance(f.hex, k.sys.hex);
          const score = age - d * 0.7 + (k.owner !== null && ctx.enemies.includes(k.owner) ? 15 : 0);
          if (score > bestScore) { bestScore = score; bestK = k; }
        }
      }
      if (bestK) {
        usedSys[bestK.sys.id] = 1;
        target = approachHex(ctx, f, bestK.sys.hex);
        stopBefore = 0;
        role = setRole(ctx, f, { kind: 'scout', task: 'patrol', sys: bestK.sys.id });
      } else {
        const post = picketPost(ctx, usedSys);
        if (post) {
          usedSys[post.id] = 1;
          target = post.hex;
          role = setRole(ctx, f, { kind: 'scout', task: 'picket', sys: post.id });
        }
      }
    }
    if (!target) continue;
    const res = travel(ctx, f, target, 'safe', stopBefore);
    if (res === 'blocked' && role) delete mem.roles[f.id];
  }
}

/** A reachable hex from which a scout can see `hex` without entering it. */
function approachHex(ctx: Ctx, f: Fleet, hex: Hex): Hex | null {
  const fl = flood(ctx, 'safe', f.hex);
  let best: Hex | null = null;
  let bestD = Infinity;
  for (let dq = -2; dq <= 2; dq++) {
    for (let dr = Math.max(-2, -dq - 2); dr <= Math.min(2, -dq + 2); dr++) {
      if (dq === 0 && dr === 0) continue;
      const h = { q: hex.q + dq, r: hex.r + dr };
      if (!inGrid(ctx, h)) continue;
      const i = idxOf(ctx, h);
      if (ctx.pull[i]) continue;
      const d = fl.dist[i];
      if (d < bestD) { bestD = d; best = h; }
    }
  }
  return best;
}

/** Our colony closest to foreign territory that has no picket yet. */
function picketPost(ctx: Ctx, used: Record<string, 1>): StarSystem | null {
  let best: StarSystem | null = null;
  let bestD = Infinity;
  for (const s of ctx.mySystems) {
    if (used[s.id]) continue;
    const d = exposure(ctx, s);
    if (d < bestD) { bestD = d; best = s; }
  }
  return best;
}

/** Distance from one of our colonies to the nearest known foreign colony (enemies count as closer). */
function exposure(ctx: Ctx, s: StarSystem): number {
  let best = 40;
  for (const k of ctx.known) {
    if (k.owner === null || k.owner === ctx.pid) continue;
    let d = distance(s.hex, k.sys.hex);
    if (ctx.enemies.includes(k.owner)) d *= 0.5;
    if (d < best) best = d;
  }
  return best;
}

// ───────────────────────────── warships ─────────────────────────────

interface Threat { hex: Hex; power: number; owner: PlayerId; fresh: boolean; armed: boolean }

/** Enemy (at war) fleets we know about right now or saw in the last two turns. */
function currentThreats(ctx: Ctx): Threat[] {
  const out: Threat[] = [];
  for (const id in ctx.mem.sightings) {
    const s = ctx.mem.sightings[id];
    if (!ctx.enemies.includes(s.owner) || ctx.turn - s.turn > 2) continue;
    out.push({ hex: { q: s.q, r: s.r }, power: s.power, owner: s.owner, fresh: s.turn === ctx.turn, armed: s.armed });
  }
  return out;
}

function hostileNear(ctx: Ctx, hex: Hex, range: number): number {
  let p = 0;
  for (const id in ctx.mem.sightings) {
    const s = ctx.mem.sightings[id];
    if (!s.armed || !ctx.enemies.includes(s.owner) || ctx.turn - s.turn > 2) continue;
    if (hexDist(s.q, s.r, hex) <= range) p += s.power;
  }
  return p;
}

function nearestOwn(ctx: Ctx, hex: Hex, pred?: (s: StarSystem) => boolean): StarSystem | null {
  let best: StarSystem | null = null;
  let bestD = Infinity;
  for (const s of ctx.mySystems) {
    if (pred && !pred(s)) continue;
    const d = distance(s.hex, hex);
    if (d < bestD) { bestD = d; best = s; }
  }
  return best;
}

/** Power that would fight beside a fleet defending this colony of ours (platforms + fleets already there). */
function localDefence(ctx: Ctx, sys: StarSystem, except?: Id): number {
  let p = platformCount(sys) * (ctx.statsCache.get(`p${ctx.pid}-platform`)?.power ?? 100);
  for (const f of myFleets(ctx)) {
    if (f.id !== except && f.hex.q === sys.hex.q && f.hex.r === sys.hex.r) p += fleetPow(ctx, f);
  }
  return p;
}

/** Power of our war fleets sitting on a colony. */
function localShips(ctx: Ctx, sys: StarSystem, power: Record<Id, number>): number {
  let p = 0;
  for (const f of myFleets(ctx)) if (f.hex.q === sys.hex.q && f.hex.r === sys.hex.r) p += power[f.id] ?? 0;
  return p;
}

/** travel() toward a fight, keeping count of how many ships each side brought (for the playtest report). */
function engage(ctx: Ctx, f: Fleet, hex: Hex): ReturnType<typeof travel> {
  const mine = f.shipIds.length;
  const res = travel(ctx, f, hex, 'war');
  if (res === 'battle' || (res === 'dead' && !ctx.state.fleets[f.id])) {
    let theirs = 0;
    for (const id in ctx.mem.sightings) {
      const s = ctx.mem.sightings[id];
      if (s.q === hex.q && s.r === hex.r && ctx.enemies.includes(s.owner) && ctx.turn - s.turn <= 1) theirs += s.ships;
    }
    const sys = systemAt(ctx.state, hex);
    if (sys) theirs += ctx.mem.sysDef[sys.id]?.platforms ?? 0;
    const c = ctx.mem.counters;
    c.battles = (c.battles ?? 0) + 1;
    c.attackShips = (c.attackShips ?? 0) + mine;
    c.defendShips = (c.defendShips ?? 0) + theirs;
  }
  return res;
}

/** The attack margin against a given defender (difficulty and, versus the human, aggression applied). */
export function attackMargin(ctx: Ctx, defender: PlayerId): number {
  let m = ctx.prof.attackMargin * ctx.beh.marginMult;
  // whoever attacked us gets hit back harder: no faction just sits there and takes it
  if (ctx.mem.wars[defender]?.defensive) m = Math.max(1.05, m * 0.82);
  if (ctx.state.players[defender]?.isHuman) m /= 0.7 + 0.3 * ctx.aggression;
  return m;
}

/** Enemy colonies we know of, with the power we expect to meet there. */
function enemyColonies(ctx: Ctx): { k: KnownSystem; est: number }[] {
  const out: { k: KnownSystem; est: number }[] = [];
  for (const k of ctx.known) {
    if (k.owner === null || k.owner === ctx.pid || !ctx.enemies.includes(k.owner)) continue;
    out.push({ k, est: estimateDefence(ctx, k.sys.id, k.owner) });
  }
  return out;
}

/** Colonies worth a standing guard, most exposed first. */
function garrisonPosts(ctx: Ctx): StarSystem[] {
  const scored = ctx.mySystems.map((s) => {
    let score = 40 - exposure(ctx, s);
    if (s.colony?.isCapital) score += 12;
    score += hostileNear(ctx, s.hex, 4) > 0 ? 20 : 0;
    return { s, score };
  });
  scored.sort((a, b) => b.score - a.score || (a.s.id < b.s.id ? -1 : 1));
  const n = Math.max(1, Math.ceil(ctx.mySystems.length / 3));
  return scored.slice(0, n).map((x) => x.s);
}

function runWarships(ctx: Ctx, fleets: Fleet[]): void {
  const { state, mem } = ctx;
  if (fleets.length === 0 || ctx.mySystems.length === 0) return;
  const posts = garrisonPosts(ctx);
  const atWar = ctx.enemies.length > 0;

  // ── roles: keep valid garrison assignments, hand new fleets a job ──
  let total = 0;
  let garrisonPower = 0;
  const power: Record<Id, number> = {};
  const postPower: Record<Id, number> = {};
  for (const f of fleets) {
    power[f.id] = fleetPow(ctx, f);
    total += power[f.id];
    const r = mem.roles[f.id];
    if (r?.kind === 'war' && r.task === 'garrison' && r.sys && state.systems[r.sys]?.owner === ctx.pid) {
      garrisonPower += power[f.id];
      postPower[r.sys] = (postPower[r.sys] ?? 0) + power[f.id];
    } else if (r && (r.kind !== 'war' || r.task === 'garrison')) {
      delete mem.roles[f.id];
    }
  }
  // a warlord at war strips its garrisons; a turtle never does
  // at war the reserve shrinks: ships tied to posts lose wars (a turtle still keeps most of its guard)
  const attacked = ctx.enemies.some((e) => ctx.mem.wars[e]?.defensive);
  const reserve = ctx.prof.reserve * (atWar ? (ctx.pers === 'turtle' && !attacked ? 0.7 : 0.5) : 1);
  for (const f of fleets) {
    if (mem.roles[f.id]) continue;
    if (garrisonPower < reserve * total - 1e-6 && posts.length > 0) {
      let post = posts[0];
      let least = Infinity;
      posts.forEach((s, i) => {
        const load = (postPower[s.id] ?? 0) * (1 + i * 0.35);
        if (load < least) { least = load; post = s; }
      });
      setRole(ctx, f, { kind: 'war', task: 'garrison', sys: post.id });
      garrisonPower += power[f.id];
      postPower[post.id] = (postPower[post.id] ?? 0) + power[f.id];
    } else {
      setRole(ctx, f, { kind: 'war', task: 'rally' });
    }
  }
  // over-garrisoned (e.g. after losses elsewhere): release the surplus to the field army
  if (garrisonPower > (reserve + 0.2) * total) {
    for (const f of fleets) {
      const r = mem.roles[f.id];
      if (r?.task !== 'garrison') continue;
      if (garrisonPower - power[f.id] < reserve * total) continue;
      garrisonPower -= power[f.id];
      setRole(ctx, f, { kind: 'war', task: 'rally' });
    }
  }

  // ── merge fleets that share a hex and a job ──
  const byHex: Record<string, Fleet[]> = {};
  for (const f of fleets) {
    const r = mem.roles[f.id];
    if (!state.fleets[f.id] || pendingBattleOf(state, f.id)) continue;
    // with the enemy at the gates a garrison and the field army fight as one
    const alarm = atWar && hostileNear(ctx, f.hex, 4) > 0;
    const tag = r?.task === 'garrison' && !alarm ? `g${r.sys}` : r?.task === 'repair' && !alarm ? 'r' : 'a';
    (byHex[`${key(f.hex)}|${tag}`] ??= []).push(f);
  }
  for (const k in byHex) {
    const group = byHex[k];
    if (group.length < 2) continue;
    group.sort((a, b) => b.shipIds.length - a.shipIds.length || (a.id < b.id ? -1 : 1));
    const into = group[0];
    for (let i = 1; i < group.length; i++) {
      if (into.shipIds.length + group[i].shipIds.length > 24) continue; // battlefields are finite
      if (mergeFleets(state, into.id, group[i].id)) delete mem.roles[group[i].id];
    }
  }
  const live = fleets.filter((f) => state.fleets[f.id] && f.shipIds.length > 0);
  for (const f of live) power[f.id] = fleetPow(ctx, f);

  const threats = currentThreats(ctx);
  const targets = atWar ? enemyColonies(ctx) : [];

  // the main objective: the enemy colony that is cheapest to take (weak and near)
  const capital = state.systems[ctx.me.capitalSystemId ?? ''] ?? ctx.mySystems[0];
  let objective: { k: KnownSystem; est: number } | null = null;
  if (targets.length > 0) {
    let bestScore = Infinity;
    for (const t of targets) {
      let score = t.est + 14 * distToMine(ctx, t.k.sys.hex);
      if (mem.targetSys === t.k.sys.id && ctx.turn - mem.targetTurn < 25) score *= 0.8; // some stubbornness
      if (score < bestScore) { bestScore = score; objective = t; }
    }
    if (objective && mem.targetSys !== objective.k.sys.id) { mem.targetSys = objective.k.sys.id; mem.targetTurn = ctx.turn; }
  } else {
    mem.targetSys = null;
  }
  // where the field army gathers: the colony nearest the objective, else the most exposed colony
  let rally: StarSystem = posts[0] ?? capital;
  if (objective) rally = nearestOwn(ctx, objective.k.sys.hex) ?? rally;
  else if (!atWar) rally = nearestOwn(ctx, (posts[0] ?? capital).hex, hasShipyard) ?? rally;

  // strongest first, so the main body picks its fight before stragglers
  live.sort((a, b) => power[b.id] - power[a.id] || (a.id < b.id ? -1 : 1));
  const committed: Record<string, number> = {};

  for (const f of live) {
    if (!state.fleets[f.id] || pendingBattleOf(state, f.id)) continue;
    const role = mem.roles[f.id] ?? setRole(ctx, f, { kind: 'war', task: 'rally' });
    const p = power[f.id];
    const armed = fleetArmed(ctx, f);
    const health = fleetHealth(ctx, f);

    // ── badly damaged: go and repair (unless the home it guards is under threat) ──
    if (role.task === 'repair') {
      if (health >= 0.9) setRole(ctx, f, { kind: 'war', task: 'rally' });
      else {
        const yard = nearestOwn(ctx, f.hex, hasShipyard) ?? nearestOwn(ctx, f.hex);
        if (yard) travel(ctx, f, yard.hex, 'war');
        continue;
      }
    } else if (health < 0.5 && role.task !== 'garrison') {
      const yard = nearestOwn(ctx, f.hex, hasShipyard) ?? nearestOwn(ctx, f.hex);
      if (yard) {
        setRole(ctx, f, { kind: 'war', task: 'repair', sys: yard.id });
        travel(ctx, f, yard.hex, 'war');
        continue;
      }
    }

    // ── intruders near our colonies ──
    if (armed && threats.length > 0) {
      let pick: Threat | null = null;
      let pickScore = Infinity;
      const leash = role.task === 'garrison' ? 3 : 9;
      const anchor = role.task === 'garrison' && role.sys ? state.systems[role.sys]?.hex ?? f.hex : f.hex;
      for (const t of threats) {
        if (distToMine(ctx, t.hex) > 4 && !(t.fresh && distance(f.hex, t.hex) <= 2)) continue;
        if (distance(anchor, t.hex) > leash) continue;
        const need = t.armed ? t.power * ctx.prof.defendMargin * ctx.beh.marginMult : 0;
        if (p < need) continue;
        const score = distance(f.hex, t.hex) - (t.armed ? 0 : 1);
        if (score < pickScore) { pickScore = score; pick = t; }
      }
      if (pick) {
        if (role.task !== 'garrison') setRole(ctx, f, { kind: 'war', task: 'defend', target: key(pick.hex) });
        const res = engage(ctx, f, pick.hex);
        if (res !== 'blocked') continue;
      }
    }

    // ── garrisons hold their post ──
    if (role.task === 'garrison' && role.sys) {
      const post = state.systems[role.sys];
      if (post && post.owner === ctx.pid) {
        // a guard that cannot hold its post even with the platforms falls back on the army instead of dying alone
        const danger = hostileNear(ctx, post.hex, 3);
        const hold = platformCount(post) * (designStats(ctx, `p${ctx.pid}-platform`)?.power ?? 100) + localShips(ctx, post, power);
        if (danger > 0 && hold < danger * 0.8 && rally.id !== post.id && hostileNear(ctx, rally.hex, 3) < danger) {
          travel(ctx, f, rally.hex, 'war');
          continue;
        }
        travel(ctx, f, post.hex, 'war');
        continue;
      }
      setRole(ctx, f, { kind: 'war', task: 'rally' });
    }

    // ── a colony of ours is threatened by more than we can beat alone: stand with its platforms ──
    if (armed && threats.length > 0) {
      let helpAt: StarSystem | null = null;
      let helpD = Infinity;
      for (const s of ctx.mySystems) {
        const danger = hostileNear(ctx, s.hex, 3);
        if (danger <= 0) continue;
        const d = distance(f.hex, s.hex);
        if (d > 8 || d >= helpD) continue;
        if (localDefence(ctx, s, f.id) + p < danger * 1.0) continue; // hopeless: do not feed it
        helpD = d; helpAt = s;
      }
      if (helpAt) {
        setRole(ctx, f, { kind: 'war', task: 'defend', sys: helpAt.id });
        travel(ctx, f, helpAt.hex, 'war');
        continue;
      }
    }

    // ── offence ──
    if (armed && atWar && targets.length > 0) {
      let best: { k: KnownSystem; est: number } | null = null;
      let bestScore = Infinity;
      for (const t of targets) {
        const owner = t.k.owner as PlayerId;
        const already = committed[t.k.sys.id] ?? 0;
        const need = t.est * attackMargin(ctx, owner);
        if (p + already < need) continue;
        // fleets go out as task forces, not one ship at a time (a lone raider may still take an empty colony next door)
        const raid = t.est <= 1 && f.shipIds.length >= 2;
        if (f.shipIds.length < ctx.beh.minTaskForce && !raid) continue;
        const cost = pathCost(ctx, 'war', f.hex, t.k.sys.hex);
        if (!(cost < 90)) continue;
        // do not walk past a stronger enemy stack sitting next to the target
        const score = cost + t.est / 25 + (already > need ? 6 : 0);
        if (score < bestScore) { bestScore = score; best = t; }
      }
      if (best) {
        committed[best.k.sys.id] = (committed[best.k.sys.id] ?? 0) + p;
        setRole(ctx, f, { kind: 'war', task: 'attack', sys: best.k.sys.id, target: key(best.k.sys.hex) });
        engage(ctx, f, best.k.sys.hex);
        continue;
      }
    }

    // ── nothing to hit yet: gather ──
    setRole(ctx, f, { kind: 'war', task: 'rally', sys: rally.id });
    travel(ctx, f, rally.hex, 'war');
  }
}

// ───────────────────────────── entry ─────────────────────────────

export function runFleets(ctx: Ctx): void {
  const { state, mem } = ctx;
  for (const id in mem.roles) if (!state.fleets[id] || state.fleets[id].owner !== ctx.pid) delete mem.roles[id];
  designStats(ctx, `p${ctx.pid}-platform`);
  const scouts: Fleet[] = [];
  const outposts: Fleet[] = [];
  const war: Fleet[] = [];
  for (const f of myFleets(ctx)) {
    const kind = fleetKind(ctx, f);
    const r = mem.roles[f.id];
    if (r && r.kind !== kind) delete mem.roles[f.id];
    (kind === 'scout' ? scouts : kind === 'outpost' ? outposts : war).push(f);
  }
  const step = (fn: () => void): void => {
    try { fn(); } catch (err) { ctx.mem.errors += 1; ctx.mem.lastError = `fleets: ${String((err as Error)?.stack ?? err)}`.slice(0, 600); }
  };
  step(() => runOutposts(ctx, outposts));
  step(() => runScouts(ctx, scouts));
  step(() => runWarships(ctx, war));
}
