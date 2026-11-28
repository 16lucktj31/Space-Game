/**
 * Intel: what this AI has SEEN of its rivals. Everything here comes from fleets returned by
 * visibility.visibleForeignFleets, colonies on currently visible hexes, and the AI's own memory of
 * earlier sightings.
 */
import { BUILDINGS } from '../data/buildings';
import { key } from '../hex';
import type { Hex, PlayerId, WeaponType } from '../types';
import { designStats, fleetArmed, fleetPow, type Ctx } from './context';
import { rivalIntel, type Sighting } from './memory';

/** Turns after which a remembered fleet sighting is forgotten. */
export const SIGHTING_MEMORY = 15;
/** Turns after which a rival design no longer counts toward its profile. */
export const DESIGN_MEMORY = 45;

/** A summary of the ships a rival has been seen fielding. All averages are per ship. */
export interface EnemyProfile {
  /** ships the profile is based on (0 = no intel) */
  samples: number;
  /** share of their sustained damage by weapon type (sums to 1 when samples > 0) */
  weaponShare: Record<WeaponType, number>;
  shields: number;
  armour: number;
  hull: number;
  pointDefence: number;
  flak: number;
  avgSize: number;
  /** share of ships with hull size >= 4 (fighters get a bonus) / <= 2 (fighters get a penalty) */
  bigShare: number;
  smallShare: number;
}

export const emptyProfile = (): EnemyProfile => ({
  samples: 0, weaponShare: { laser: 0, railgun: 0, missile: 0, fighter: 0 },
  shields: 0, armour: 0, hull: 0, pointDefence: 0, flak: 0, avgSize: 0, bigShare: 0, smallShare: 0,
});

/** Record this turn's sightings and forget stale ones. */
export function updateIntel(ctx: Ctx): void {
  const { state, mem, me, turn } = ctx;
  const seenNow: Record<string, 1> = {};
  const counts: Record<number, Record<string, number>> = {};
  const powerNow: Record<number, number> = {};

  for (const f of ctx.foreign) {
    seenNow[f.id] = 1;
    const power = fleetPow(ctx, f);
    const s: Sighting = { owner: f.owner, q: f.hex.q, r: f.hex.r, power: Math.round(power), ships: f.shipIds.length, armed: fleetArmed(ctx, f), turn };
    mem.sightings[f.id] = s;
    powerNow[f.owner] = (powerNow[f.owner] ?? 0) + (s.armed ? power : 0);
    const c = (counts[f.owner] ??= {});
    for (const sid of f.shipIds) {
      const ship = state.ships[sid];
      if (!ship) continue;
      const st = designStats(ctx, ship.designId);
      // unarmed civilians tell us nothing about how they fight
      if (!st || st.weapons.length === 0 || st.hullId === 'scout') continue;
      c[ship.designId] = (c[ship.designId] ?? 0) + 1;
    }
  }

  for (const owner in counts) {
    const r = rivalIntel(mem, Number(owner));
    r.lastSeen = turn;
    for (const d in counts[owner]) {
      const old = r.designs[d];
      r.designs[d] = { n: Math.max(counts[owner][d], old ? Math.max(1, old.n - 1) : 0), turn };
    }
  }
  for (const owner in powerNow) {
    const r = rivalIntel(mem, Number(owner));
    r.lastSeen = turn;
    const faded = r.peakPower * Math.pow(0.97, Math.max(0, turn - r.peakTurn));
    if (powerNow[owner] >= faded) { r.peakPower = Math.round(powerNow[owner]); r.peakTurn = turn; }
  }

  // forget: old sightings, dead owners, and fleets that are no longer where we can see they should be
  for (const id in mem.sightings) {
    const s = mem.sightings[id];
    const gone = !s || turn - s.turn > SIGHTING_MEMORY || !state.players[s.owner]?.alive
      || (!seenNow[id] && me.visible[`${s.q},${s.r}`] === 1);
    if (gone) delete mem.sightings[id];
  }
  for (const pid in mem.rivals) {
    const r = mem.rivals[pid];
    if (!state.players[Number(pid)]?.alive) { delete mem.rivals[pid]; continue; }
    const ids = Object.keys(r.designs ?? {});
    for (const d of ids) if (turn - r.designs[d].turn > DESIGN_MEMORY) delete r.designs[d];
    const left = Object.keys(r.designs);
    if (left.length > 14) {
      left.sort((a, b) => r.designs[a].turn - r.designs[b].turn);
      for (const d of left.slice(0, left.length - 14)) delete r.designs[d];
    }
  }

  // what is defending foreign colonies we can see right now
  const fleetAt: Record<string, Record<number, number>> = {};
  for (const f of ctx.foreign) {
    const k = key(f.hex);
    (fleetAt[k] ??= {})[f.owner] = (fleetAt[k][f.owner] ?? 0) + fleetPow(ctx, f);
  }
  for (const k of ctx.known) {
    const id = k.sys.id;
    if (k.owner === null || k.owner === ctx.pid) { delete mem.sysDef[id]; continue; }
    const hk = key(k.sys.hex);
    if (me.visible[hk] !== 1) continue;
    let platforms = 0;
    for (const b of k.sys.colony?.buildings ?? []) if (BUILDINGS[b]?.platform) platforms++;
    mem.sysDef[id] = { platforms, fleet: Math.round(fleetAt[hk]?.[k.owner] ?? 0), turn };
    if (platforms > 0) {
      const st = designStats(ctx, `p${k.owner}-platform`);
      if (st) rivalIntel(mem, k.owner).platPower = st.power;
    }
  }
  for (const id in mem.sysDef) if (!state.systems[id]) delete mem.sysDef[id];
}

/** Aggregate profile of one rival from the designs we remember seeing. */
export function profileOf(ctx: Ctx, rival: PlayerId): EnemyProfile {
  const out = emptyProfile();
  const r = ctx.mem.rivals[rival];
  if (!r) return out;
  let dps = 0;
  for (const d in r.designs) {
    const st = designStats(ctx, d);
    if (!st) continue;
    const n = Math.max(1, r.designs[d].n);
    out.samples += n;
    out.shields += st.shields * n;
    out.armour += st.armour * n;
    out.hull += st.hull * n;
    out.pointDefence += st.pointDefence * n;
    out.flak += st.flak * n;
    out.avgSize += st.size * n;
    if (st.size >= 4) out.bigShare += n;
    if (st.size <= 2) out.smallShare += n;
    for (const w of st.weapons) {
      const v = ((w.damage * w.accuracy) / 100 / Math.max(1, w.cooldown)) * n;
      out.weaponShare[w.type] += v;
      dps += v;
    }
  }
  if (out.samples === 0) return out;
  const n = out.samples;
  out.shields /= n; out.armour /= n; out.hull /= n; out.pointDefence /= n; out.flak /= n; out.avgSize /= n;
  out.bigShare /= n; out.smallShare /= n;
  if (dps > 0) for (const t of Object.keys(out.weaponShare) as WeaponType[]) out.weaponShare[t] /= dps;
  return out;
}

/** Total armed power of a rival's fleets as far as we know: recent sightings, or a fading memory of the most we ever saw. */
export function knownFleetPower(ctx: Ctx, rival: PlayerId): number {
  let recent = 0;
  for (const id in ctx.mem.sightings) {
    const s = ctx.mem.sightings[id];
    if (s.owner === rival && s.armed) recent += s.power;
  }
  const r = ctx.mem.rivals[rival];
  const faded = r ? r.peakPower * Math.pow(0.97, Math.max(0, ctx.turn - r.peakTurn)) : 0;
  return Math.max(recent, faded);
}

export function knownColonies(ctx: Ctx, rival: PlayerId): number {
  let n = 0;
  for (const k of ctx.known) if (k.owner === rival) n++;
  return n;
}

/** Strength of a rival from what we know, on the same scale as diplomacy.playerStrength (20 per colony + fleet power). */
export function knownStrength(ctx: Ctx, rival: PlayerId): number {
  return knownFleetPower(ctx, rival) + 20 * knownColonies(ctx, rival);
}

/** Power of one defence platform of this rival (observed, else a guess that grows with the game). */
export function platformPower(ctx: Ctx, rival: PlayerId): number {
  const seen = ctx.mem.rivals[rival]?.platPower ?? 0;
  return seen > 0 ? seen : 110 * (1 + ctx.turn / 200);
}

/** Remembered armed enemy power within `range` of a hex (sightings up to `maxAge` turns old). */
export function enemyPowerNear(ctx: Ctx, hex: Hex, range: number, maxAge: number, owner?: PlayerId): number {
  let p = 0;
  for (const id in ctx.mem.sightings) {
    const s = ctx.mem.sightings[id];
    if (!s.armed || ctx.turn - s.turn > maxAge) continue;
    if (owner !== undefined ? s.owner !== owner : !ctx.enemies.includes(s.owner)) continue;
    const d = (Math.abs(s.q - hex.q) + Math.abs(s.r - hex.r) + Math.abs(s.q + s.r - hex.q - hex.r)) / 2;
    if (d <= range) p += s.power;
  }
  return p;
}

/** Estimated power defending a foreign colony: what we last saw there, or a cautious guess. */
export function estimateDefence(ctx: Ctx, sysId: string, owner: PlayerId): number {
  const sys = ctx.state.systems[sysId];
  if (!sys) return Infinity;
  const plat = platformPower(ctx, owner);
  const def = ctx.mem.sysDef[sysId];
  let est: number;
  if (def) {
    const age = ctx.turn - def.turn;
    est = def.platforms * plat + def.fleet * (age > 12 ? 0.5 : 1);
    if (age > 25) est += plat * 0.5;
  } else {
    est = plat * 0.75;
  }
  // fleets seen near it recently may come to help
  const k = `${sys.hex.q},${sys.hex.r}`;
  let near = 0;
  for (const id in ctx.mem.sightings) {
    const s = ctx.mem.sightings[id];
    if (s.owner !== owner || !s.armed || ctx.turn - s.turn > 6) continue;
    if (`${s.q},${s.r}` === k && def && def.turn >= s.turn) continue; // already counted
    const d = (Math.abs(s.q - sys.hex.q) + Math.abs(s.r - sys.hex.r) + Math.abs(s.q + s.r - sys.hex.q - sys.hex.r)) / 2;
    if (d <= 2) near += s.power;
  }
  return est + near * 0.6;
}

/**
 * Whose ships should our designs counter? The enemy we are fighting (the one we know most about),
 * else the human if we have seen their ships, else any rival we have data on.
 */
export function mainEnemy(ctx: Ctx): PlayerId | null {
  let best: PlayerId | null = null;
  let bestScore = -1;
  for (const p of ctx.state.players) {
    if (p.id === ctx.pid || !p.alive) continue;
    const r = ctx.mem.rivals[p.id];
    const samples = r ? Object.keys(r.designs).length : 0;
    if (samples === 0) continue;
    let score = samples + knownFleetPower(ctx, p.id) / 100;
    if (ctx.enemies.includes(p.id)) score += 1000;
    if (p.isHuman) score += 100;
    if (score > bestScore) { bestScore = score; best = p.id; }
  }
  return best;
}
