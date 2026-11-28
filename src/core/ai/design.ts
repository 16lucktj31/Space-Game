/**
 * Ship design: the counter-play part of the AI. `chooseLoadout` is pure — given what a rival has been
 * seen fielding it picks weapons that exploit their defences and utilities that blunt their weapons.
 * `runDesigns` keeps a short list of up-to-date designs (line ship, escort, missile boat, carrier).
 */
import { HULLS } from '../data/hulls';
import { bestUnlocked, createDesign, retireDesign, validateDesign } from '../designs';
import { dequeue, enqueue } from '../economy';
import type { ComponentDef, ComponentId, HullId, Player, ShipDesign, WeaponType } from '../types';
import type { Ctx } from './context';
import { emptyProfile, mainEnemy, profileOf, type EnemyProfile } from './intel';
import type { DesignRole } from './memory';

export interface Loadout { weapons: ComponentId[]; utilities: ComponentId[] }

const WEAPON_TYPES: WeaponType[] = ['laser', 'railgun', 'missile', 'fighter'];

const sustained = (c: ComponentDef): number => {
  const w = c.weapon!;
  return ((w.damage * w.accuracy) / 100 / Math.max(1, w.cooldown)) * (1 + 0.04 * (w.range - 3));
};

/** How well each weapon type does against the profile (1 = neutral). Exported for tests/UI hints. */
export function weaponEffectiveness(type: WeaponType, intel: EnemyProfile | null): number {
  if (!intel || intel.samples <= 0) return 1;
  const S = Math.max(0, intel.shields);
  const A = Math.max(0, intel.armour);
  const H = Math.max(1, intel.hull);
  const total = S + A + H;
  if (type === 'laser') return total / (S / 1.5 + A / 0.5 + H);
  if (type === 'railgun') return total / (S / 0.5 + A / 1.5 + H);
  if (type === 'missile') {
    const stopped = Math.min(0.85, 1 - Math.pow(0.75, intel.pointDefence * 1.5));
    return (1 - stopped) * (intel.pointDefence < 0.25 ? 1.3 : 1);
  }
  const cut = Math.min(0.85, 1 - Math.pow(0.65, intel.flak * 1.5));
  const size = intel.bigShare * 1.35 + intel.smallShare * 0.6 + Math.max(0, 1 - intel.bigShare - intel.smallShare);
  return (1 - cut) * size * (intel.flak < 0.25 && intel.bigShare >= 0.4 ? 1.2 : 1);
}

/**
 * Pick weapons and utilities for a hull.
 *  weapons:   shield-heavy enemy → lasers · armour-heavy → railguns · no point defence → missiles ·
 *             big hulls without flak (and a carrier hull) → fighters · no intel → a balanced mix
 *  utilities: they use missiles → point defence · fighters → flak · lasers → armour · railguns → shields,
 *             plus an engine (and repair drones) when there are slots to spare
 */
export function chooseLoadout(
  player: Pick<Player, 'unlockedComponents'>, hullId: HullId, intel: EnemyProfile | null, role: DesignRole = 'line',
): Loadout {
  const hull = HULLS[hullId];
  const out: Loadout = { weapons: [], utilities: [] };
  if (!hull) return out;
  const known = !!intel && intel.samples > 0;
  const prof = intel ?? emptyProfile();

  // ── weapons ──
  const scored: { c: ComponentDef; score: number; type: WeaponType }[] = [];
  for (const type of WEAPON_TYPES) {
    if (type === 'fighter' && !hull.allowsFighters) continue;
    const c = bestUnlocked(player, (x) => x.weapon?.type === type);
    if (!c) continue;
    let score = sustained(c) * weaponEffectiveness(type, intel);
    if (role === 'strike' && type === 'missile') score *= 3;
    if (role === 'carrier' && type === 'fighter') score *= 1.6;
    // a screen fights at close quarters: it should not depend on slow-reloading missiles
    if (role === 'escort' && type === 'missile') score *= 0.7;
    scored.push({ c, score, type });
  }
  scored.sort((a, b) => b.score - a.score);
  const slots = hull.weaponSlots;
  if (scored.length > 0 && slots > 0) {
    const first = scored[0];
    const second = scored[1];
    let nFirst = slots;
    if (second && slots >= 2) {
      const dominant = first.score > second.score * 1.4;
      if (!known) nFirst = Math.ceil(slots / 2);            // no intel: balanced
      else if (!dominant) nFirst = Math.ceil((slots * 2) / 3);
    }
    for (let i = 0; i < slots; i++) out.weapons.push(i < nFirst || !second ? first.c.id : second.c.id);
    // with no intel and room to spare, a third weapon type keeps the design honest against anything
    const third = scored[2];
    if (!known && third && slots >= 4 && third.type !== 'fighter') out.weapons[slots - 1] = third.c.id;
  }

  // ── utilities ──
  const best = {
    pd: bestUnlocked(player, (c) => !!c.effects?.pointDefence),
    flak: bestUnlocked(player, (c) => !!c.effects?.flak),
    armour: bestUnlocked(player, (c) => c.slot === 'utility' && !!c.effects?.armour),
    shield: bestUnlocked(player, (c) => c.slot === 'utility' && !!c.effects?.shields),
    engine: bestUnlocked(player, (c) => c.slot === 'utility' && !!c.effects?.speed),
    repair: bestUnlocked(player, (c) => !!c.effects?.repair),
  };
  type Cat = keyof typeof best;
  const uSlots = hull.utilitySlots;
  const ws = prof.weaponShare;
  const screen = role === 'escort' ? 1.5 : 1;
  const base: Record<Cat, number> = {
    pd: known ? (ws.missile >= 0.15 ? 12 + 30 * ws.missile : 1) * screen : (uSlots >= 3 ? 4 : 1.5) * screen,
    flak: known ? (ws.fighter >= 0.1 ? 12 + 30 * ws.fighter : 0.5) * screen : (uSlots >= 4 ? 2 : 0.5),
    armour: known ? 6 + 10 * (ws.laser - ws.railgun) : 7,
    shield: known ? 6 + 10 * (ws.railgun - ws.laser) : 6.5,
    engine: uSlots >= 3 ? 5.5 + (hull.speed <= 2 ? 3 : 0) : uSlots === 2 ? 3 : 0,
    repair: uSlots >= 4 ? 4.5 : 0,
  };
  const decay: Record<Cat, number> = { pd: 0.4, flak: 0.4, armour: 0.6, shield: 0.6, engine: 0, repair: 0 };
  const have: Record<Cat, number> = { pd: 0, flak: 0, armour: 0, shield: 0, engine: 0, repair: 0 };
  for (let i = 0; i < uSlots; i++) {
    let pick: Cat | null = null;
    let pickScore = 0;
    for (const cat of Object.keys(best) as Cat[]) {
      const c = best[cat];
      if (!c) continue;
      if (c.maxPerShip !== undefined && have[cat] >= c.maxPerShip) continue;
      const s = base[cat] * Math.pow(decay[cat], have[cat]);
      if (s > pickScore) { pickScore = s; pick = cat; }
    }
    if (!pick) break;
    have[pick] += 1;
    out.utilities.push(best[pick]!.id);
  }
  return out;
}

// ───────────────────────────── managing the design list ─────────────────────────────

const CLASS_NAME: Record<DesignRole, Partial<Record<HullId, string>>> = {
  line: { frigate: 'Raider', destroyer: 'Warden', cruiser: 'Vanguard', dreadnought: 'Colossus', carrier: 'Citadel' },
  escort: { frigate: 'Picket', destroyer: 'Sentinel', cruiser: 'Bulwark' },
  strike: { frigate: 'Dart', destroyer: 'Javelin', cruiser: 'Ballista', dreadnought: 'Trebuchet' },
  carrier: { carrier: 'Hive' },
};
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI', 'XVII', 'XVIII', 'XIX', 'XX'];
const roman = (n: number): string => ROMAN[n - 1] ?? String(n);

const sameParts = (a: string[], b: string[]): boolean => {
  if (a.length !== b.length) return false;
  const x = [...a].sort();
  const y = [...b].sort();
  return x.every((v, i) => v === y[i]);
};

function wantedHulls(player: Player): Partial<Record<DesignRole, HullId>> {
  const has = (h: HullId): boolean => player.unlockedHulls.includes(h);
  const out: Partial<Record<DesignRole, HullId>> = {};
  const line: HullId = has('dreadnought') ? 'dreadnought' : has('cruiser') ? 'cruiser' : has('destroyer') ? 'destroyer' : 'frigate';
  if (!has(line)) return out;
  out.line = line;
  if (line === 'dreadnought') out.escort = has('cruiser') ? 'cruiser' : 'destroyer';
  else if (line === 'cruiser') out.escort = has('destroyer') ? 'destroyer' : 'frigate';
  else if (line === 'destroyer') out.escort = 'frigate';
  if (out.escort && !has(out.escort)) delete out.escort;
  const missiles = !!bestUnlocked(player, (c) => c.weapon?.type === 'missile');
  if (missiles && line !== 'frigate') out.strike = line === 'dreadnought' && has('cruiser') ? 'cruiser' : has('destroyer') ? 'destroyer' : undefined;
  if (!out.strike) delete out.strike;
  if (has('carrier') && bestUnlocked(player, (c) => c.weapon?.type === 'fighter')) out.carrier = 'carrier';
  return out;
}

function queueRefs(ctx: Ctx, designId: string): number {
  let n = 0;
  for (const s of ctx.mySystems) for (const q of s.colony?.queue ?? []) if (q.kind === 'ship' && q.ref === designId) n++;
  return n;
}

function profileSig(p: EnemyProfile): string {
  if (p.samples === 0) return 'none';
  const r = (x: number): number => Math.round(x * 4);
  const ws = p.weaponShare;
  const lean = p.shields > p.armour * 1.3 ? 's' : p.armour > p.shields * 1.3 ? 'a' : 'b';
  return `${r(ws.laser)}${r(ws.railgun)}${r(ws.missile)}${r(ws.fighter)}${lean}${p.pointDefence >= 0.25 ? 'p' : ''}${p.flak >= 0.25 ? 'f' : ''}${p.bigShare >= 0.4 ? 'B' : ''}`;
}

/** The design this AI currently builds for a role (undefined if it has none). */
export function roleDesign(ctx: Ctx, role: DesignRole): ShipDesign | undefined {
  const id = ctx.mem.designs.roles[role];
  if (!id) return undefined;
  const d = ctx.me.designs.find((x) => x.id === id);
  return d && !d.retired ? d : undefined;
}

export function runDesigns(ctx: Ctx): void {
  const { me, mem, state, pid } = ctx;
  const dm = mem.designs;

  // retire superseded designs once no queue still needs them
  dm.obsolete = dm.obsolete.filter((id) => {
    const d = me.designs.find((x) => x.id === id);
    if (!d || d.retired || d.builtIn) return false;
    if (queueRefs(ctx, id) > 0) return true;
    retireDesign(state, pid, id);
    return false;
  });

  const foe = mainEnemy(ctx);
  const intel = foe !== null ? profileOf(ctx, foe) : emptyProfile();
  const sig = `${me.unlockedComponents.length}|${me.unlockedHulls.length}|${foe ?? '-'}|${profileSig(intel)}`;
  const wanted = wantedHulls(me);
  // a dedicated missile boat is pointless against a fleet bristling with point defence
  if (intel.samples > 0 && intel.pointDefence >= 0.75) delete wanted.strike;
  const missingRole = (Object.keys(wanted) as DesignRole[]).some((r) => !roleDesign(ctx, r));
  if (sig === dm.sig && !missingRole) return;
  // react at a measured pace unless a role has no design at all (new hull unlocked, first turn)
  if (!missingRole && ctx.turn - dm.turn < ctx.beh.reactEvery) return;
  dm.sig = sig;
  dm.turn = ctx.turn;

  const prefix = (me.name.split(/\s+/)[0] || 'Fleet').slice(0, 9);
  for (const role of ['line', 'escort', 'strike', 'carrier'] as DesignRole[]) {
    const hullId = wanted[role];
    const current = roleDesign(ctx, role);
    if (!hullId) {
      if (current) { if (!current.builtIn) dm.obsolete.push(current.id); delete dm.roles[role]; }
      continue;
    }
    const load = chooseLoadout(me, hullId, intel.samples > 0 ? intel : null, role);
    if (load.weapons.length === 0) continue;
    if (current && current.hullId === hullId && sameParts(current.weapons, load.weapons) && sameParts(current.utilities, load.utilities)) continue;

    // an existing live design with exactly this fit (e.g. the built-in frigate) is reused
    let next = me.designs.find((d) => !d.retired && d.hullId === hullId && d.id !== current?.id
      && !Object.values(dm.roles).includes(d.id) && sameParts(d.weapons, load.weapons) && sameParts(d.utilities, load.utilities));
    if (!next) {
      const cls = CLASS_NAME[role][hullId] ?? HULLS[hullId].name;
      let mk = (dm.mk[role] ?? 0) + 1;
      let spec = { name: '', hullId, weapons: load.weapons, utilities: load.utilities };
      let ok = false;
      for (let tries = 0; tries < 6 && !ok; tries++, mk++) {
        spec = { ...spec, name: `${prefix} ${cls} Mk ${roman(mk)}`.slice(0, 24) };
        ok = validateDesign(me, spec).length === 0;
        if (ok) break;
      }
      if (!ok) continue;
      dm.mk[role] = mk;
      try { next = createDesign(state, pid, spec); } catch { continue; }
      mem.counters.designsMade += 1;
    }
    dm.roles[role] = next.id;
    if (current) {
      // queued-but-unstarted hulls of the old model are swapped for the new one
      for (const s of ctx.mySystems) {
        for (const q of [...(s.colony?.queue ?? [])]) {
          if (q.kind !== 'ship' || q.ref !== current.id || q.progress > 0) continue;
          if (dequeue(state, s.id, q.id)) enqueue(state, s.id, 'ship', next.id);
        }
      }
      if (!current.builtIn) dm.obsolete.push(current.id);
    }
  }
  // safety net: never let the custom list grow without bound
  const live = me.designs.filter((d) => !d.retired && !d.builtIn);
  if (live.length > 6) {
    const keep = new Set(Object.values(dm.roles));
    for (const d of live) if (!keep.has(d.id) && !dm.obsolete.includes(d.id)) dm.obsolete.push(d.id);
  }
}
