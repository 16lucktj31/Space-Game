/** Research choice: personality-weighted scoring of the techs available right now, reacting to what rivals field. */
import { BUILDINGS } from '../data/buildings';
import { COMPONENTS } from '../data/components';
import { FINAL_TECH, TECH_LIST, TECHS } from '../data/techs';
import { availableTechs, canResearch, queueResearch, researchChain, setResearch } from '../research';
import type { Era, TechDef, TechId } from '../types';
import type { Ctx } from './context';
import { emptyProfile, mainEnemy, profileOf, type EnemyProfile } from './intel';

const ERA_RANK: Record<Era, number> = { chemical: 0, fusion: 1, antimatter: 2, exotic: 3 };
const HULL_VALUE: Record<string, number> = { destroyer: 45, cruiser: 50, carrier: 30, dreadnought: 50 };
const BUILDING_VALUE: Record<string, number> = {
  trade_hub: 26, defence_platform: 30, sensor_array: 3, orbital_foundry: 16, research_institute: 16, stock_exchange: 12,
};

const BASICS = ['interstellar_commerce', 'industrial_automation', 'orbital_defence', 'scientific_method'];
const ERA_GAP = [1.15, 1, 0.55, 0.3];
const ERA_GAP_CHAIN = [1.15, 1, 0.85, 0.65];

/** What a tech is worth by itself to this faction (before dividing by cost). */
function ownValue(ctx: Ctx, t: TechDef, enemy: EnemyProfile, atWar: boolean): number {
  const p = ctx.prof;
  let v = 0;
  const b = t.bonus;
  if (b) {
    v += (b.creditsPct ?? 0) * 0.7 * p.wCredits;
    v += (b.productionPct ?? 0) * 1.0 * p.wProduction;
    v += (b.researchPct ?? 0) * 1.0 * p.wResearch;
    v += (b.buildingSlots ?? 0) * 12;
    v += (b.sensorRange ?? 0) * 3;
    v += (b.repairRate ?? 0) * 40;
  }
  const mil = atWar ? 1.5 : 1;
  for (const h of t.unlocks.hulls ?? []) v += (HULL_VALUE[h] ?? 10) * mil;
  for (const id of t.unlocks.buildings ?? []) {
    let bv = BUILDING_VALUE[id] ?? 5;
    if (BUILDINGS[id]?.platform) bv *= ctx.pers === 'turtle' ? 2.5 : atWar ? 1.6 : 1;
    if (id === 'research_institute') bv *= p.wResearch;
    if (id === 'orbital_foundry') bv *= p.wProduction;
    v += bv;
  }
  for (const id of t.unlocks.components ?? []) {
    const c = COMPONENTS[id];
    if (!c) continue;
    if (c.weapon) {
      let w = 10 * mil;
      // weapons that exploit what the enemy lacks
      if (enemy.samples > 0) {
        if (c.weapon.type === 'missile' && enemy.pointDefence < 0.3) w *= 1.4;
        if (c.weapon.type === 'laser' && enemy.shields > enemy.armour * 1.3) w *= 1.4;
        if (c.weapon.type === 'railgun' && enemy.armour > enemy.shields * 1.3) w *= 1.4;
        if (c.weapon.type === 'fighter' && enemy.bigShare > 0.4 && enemy.flak < 0.3) w *= 1.4;
      }
      v += w;
    } else if (c.effects) {
      const e = c.effects;
      if (e.pointDefence) v += 4 + (enemy.weaponShare.missile >= 0.15 ? 30 : 0);
      if (e.flak) v += 3 + (enemy.weaponShare.fighter >= 0.1 ? 30 : 0);
      if (e.shields) v += 8 * mil + (enemy.weaponShare.railgun > 0.4 ? 8 : 0);
      if (e.armour) v += 8 * mil + (enemy.weaponShare.laser > 0.4 ? 8 : 0);
      if (e.speed) v += 6;
      if (e.sensorRange) v += 2;
      if (e.repair) v += 5;
      if (e.cloak) v += 1;
    }
  }
  for (const pr of t.unlocks.projects ?? []) v += pr === 'dyson_sphere' ? 250 : 20;
  return v;
}

/** Score every available tech; highest first. Exported for tests. */
export function scoreTechs(ctx: Ctx): { id: TechId; score: number }[] {
  const me = ctx.me;
  const avail = availableTechs(me);
  if (avail.length === 0) return [];
  const foe = mainEnemy(ctx);
  const enemy = foe !== null ? profileOf(ctx, foe) : emptyProfile();
  const atWar = ctx.enemies.length > 0;

  const own: Record<TechId, number> = {};
  for (const t of TECH_LIST) if (!me.research.researched.includes(t.id)) own[t.id] = ownValue(ctx, t, enemy, atWar);

  // techs that open the way to something valuable inherit part of that value (two levels deep)
  const children: Record<TechId, TechId[]> = {};
  for (const t of TECH_LIST) for (const pr of t.prereqs) (children[pr] ??= []).push(t.id);
  const lookahead = (id: TechId, depth: number): number => {
    let best = 0;
    for (const c of children[id] ?? []) {
      if (own[c] === undefined) continue;
      const v = (own[c] * ctx.prof.branch[TECHS[c].branch]) / Math.pow(TECHS[c].cost, 0.25) + (depth > 0 ? lookahead(c, depth - 1) * 0.5 : 0);
      if (v > best) best = v;
    }
    return best;
  };

  const chain = new Set(researchChain(me, FINAL_TECH));
  const done = me.research.researched.length;
  // the capstone pulls harder as the game goes on, so every faction eventually reaches for it
  const pull = ctx.prof.dysonPull * (done >= 8 ? 1 : 0.4) + Math.max(0, (ctx.turn - 140) / 120);

  // do not leave whole eras behind: find the oldest era with something still unresearched
  let oldest = 3;
  for (const t of avail) oldest = Math.min(oldest, ERA_RANK[t.era]);

  const out: { id: TechId; score: number }[] = [];
  for (const t of avail) {
    let v = own[t.id] * ctx.prof.branch[t.branch] + lookahead(t.id, 1) * 2.2;
    if (chain.has(t.id)) v = v * (1 + 0.35 * pull) + 7 * pull;
    let score = (v + 1) / Math.pow(t.cost, 0.8);
    // the cheap basics every empire needs come first, whatever its personality
    if (BASICS.includes(t.id)) score *= 3;
    // real warships early: the destroyer hull and the road to it
    if (t.id === 'warship_doctrine') score *= 2;
    else if (t.id === 'rocketry') score *= 1.6;
    // …and nobody races two eras ahead while older techs are still open
    // (a faction set on the capstone may run further ahead along that one chain once the basics are in)
    const gap = Math.min(3, ERA_RANK[t.era] - oldest);
    score *= chain.has(t.id) && pull >= 2 && done >= 10 ? ERA_GAP_CHAIN[gap] : ERA_GAP[gap];
    out.push({ id: t.id, score });
  }
  out.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
  return out;
}

/** Make sure something is being researched; re-think now and then (new enemy weapons, war). */
export function runResearch(ctx: Ctx): void {
  const { me, state, mem } = ctx;
  const r = me.research;
  const stale = !!r.current && !canResearch(me, r.current);
  const due = ctx.turn - mem.researchEval >= ctx.beh.reactEvery;
  if (r.current && !stale && !due && r.queue.length >= 3) return;
  const ranked = scoreTechs(ctx);
  if (ranked.length === 0) return;
  // always keep one tech lined up behind the current one so overflow is never wasted
  const lineUp = (): void => {
    for (const x of ranked) {
      if (r.queue.length >= 3) return;
      if (x.id !== r.current && !r.queue.includes(x.id)) queueResearch(state, ctx.pid, x.id);
    }
  };
  if (r.current && !stale && !due) { lineUp(); return; }
  mem.researchEval = ctx.turn;
  if (!r.current || stale) {
    r.queue = [];
    setResearch(state, ctx.pid, ranked[0].id);
    lineUp();
    return;
  }
  // switch only for something clearly better (progress on the old tech is banked by research.ts)
  const cur = ranked.find((x) => x.id === r.current);
  const t = TECHS[r.current];
  const nearlyDone = !!t && r.progress >= t.cost * 0.6;
  if (!nearlyDone && (!cur || ranked[0].score > cur.score * 1.8)) {
    r.queue = [];
    setResearch(state, ctx.pid, ranked[0].id);
  }
  lineUp();
}
