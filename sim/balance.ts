/**
 * BALANCE LAB — `npm run balance` (tsx sim/balance.ts). Owned by the SHIPS & COMBAT agent.
 *
 * Builds equal-cost fleets of representative ship designs, auto-resolves every pairing a few hundred
 * times with the real combat engine and battle AI (alternating which fleet attacks), checks the
 * counter-system claims of DESIGN.md §5 and writes the results to BALANCE.md.
 *
 *   BATTLES=100 npm run balance      fewer battles per pairing (quicker, noisier; default 300)
 *   NOWRITE=1  npm run balance       print only, leave BALANCE.md alone
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { simulateDuel } from '../src/core/combat';
import type { DuelDesign } from '../src/core/combat';
import {
  FIGHTER_BIG_BONUS, FIGHTER_SMALL_PENALTY, FLAK_AREA_REDUCTION, FLAK_REDUCTION, PD_AREA_INTERCEPT, PD_INTERCEPT,
} from '../src/core/combat/constants';
import { COMPONENTS } from '../src/core/data/components';
import { HULLS } from '../src/core/data/hulls';
import { ASTEROID_DEFENCE_BONUS } from '../src/core/data/rules';
import { computeStats } from '../src/core/designs';
import type { HullId, Terrain } from '../src/core/types';

const BATTLES = Math.max(2, Number(process.env.BATTLES ?? 300));
/** Each pairing is fought at several fleet budgets so that whole-ship rounding does not favour one side. */
const BUDGETS = [1000, 1350, 1700];

// ───────────────────────────── roster ─────────────────────────────

const D = (name: string, hullId: HullId, weapons: string[], utilities: string[]): DuelDesign => ({ name, hullId, weapons, utilities });
const rep = <T>(n: number, x: T): T[] => Array.from({ length: n }, () => x);

interface Entry {
  id: string;
  name: string;
  /** one "pack" of ships; fleets are whole numbers of packs */
  pack: DuelDesign[];
  what: string;
}

// Fusion-era parts throughout (the first era in which every weapon family and both active defences exist).
const laserBoat = D('Laser boat', 'destroyer', rep(3, 'laser_2'), ['shield_2', 'armour_2']);
const railBrawler = D('Railgun brawler', 'destroyer', rep(3, 'railgun_2'), ['shield_2', 'armour_2']);
const missileBoat = D('Missile boat', 'destroyer', rep(3, 'missile_2'), ['shield_2', 'armour_2']);
const pdEscort = D('PD escort', 'destroyer', ['laser_2', 'railgun_2', 'laser_2'], ['pd_1', 'armour_2']);
const flakEscort = D('Flak escort', 'destroyer', ['laser_2', 'railgun_2', 'railgun_2'], ['flak_1', 'shield_2']);
const shieldTank = D('Shield tank', 'destroyer', ['laser_2', 'railgun_2', 'laser_2'], rep(2, 'shield_2'));
const armourTank = D('Armour tank', 'destroyer', ['laser_2', 'railgun_2', 'laser_2'], rep(2, 'armour_2'));
const carrier = D('Strike carrier', 'carrier', rep(4, 'fighter_1'), ['shield_2', 'armour_2', 'pd_1']);
const frigate = D('Frigate', 'frigate', ['laser_2', 'railgun_2'], ['armour_2']);
const lineDestroyer = D('Line destroyer', 'destroyer', ['laser_2', 'railgun_2', 'laser_2'], ['shield_2', 'armour_2']);
const lineCruiser = D('Line cruiser', 'cruiser', ['laser_2', 'railgun_2', 'laser_2', 'railgun_2'], ['shield_2', 'armour_2', 'shield_2']);
const dreadnought = D('Dreadnought', 'dreadnought', ['laser_2', 'railgun_2', 'laser_2', 'railgun_2', 'laser_2', 'railgun_2'], ['shield_2', 'armour_2', 'shield_2', 'armour_2']);

const ROSTER: Entry[] = [
  { id: 'LAS', name: 'Laser boats', pack: [laserBoat], what: 'destroyers, 3 lasers, balanced defence' },
  { id: 'RAIL', name: 'Railgun brawlers', pack: [railBrawler], what: 'destroyers, 3 railguns, balanced defence' },
  { id: 'MIS', name: 'Missile boats', pack: [missileBoat], what: 'destroyers, 3 missiles, no escorts' },
  { id: 'MPD', name: 'Missile boats + PD escorts', pack: [missileBoat, missileBoat, pdEscort], what: '2 missile boats per PD escort' },
  { id: 'PDE', name: 'PD escorts', pack: [pdEscort], what: 'gun destroyers with point defence' },
  { id: 'FLK', name: 'Flak escorts', pack: [flakEscort], what: 'gun destroyers with flak' },
  { id: 'SHT', name: 'Shield tanks', pack: [shieldTank], what: 'destroyers, mixed guns, all defence slots on shields' },
  { id: 'ART', name: 'Armour tanks', pack: [armourTank], what: 'destroyers, mixed guns, all defence slots on armour' },
  { id: 'CAR', name: 'Strike carriers', pack: [carrier], what: 'carriers, 4 fighter wings, no escorts' },
  { id: 'SWM', name: 'Frigate swarm', pack: [frigate], what: 'many cheap mixed-gun frigates' },
  { id: 'DES', name: 'Line destroyers', pack: [lineDestroyer], what: 'mixed guns, balanced defence' },
  { id: 'CRU', name: 'Line cruisers', pack: [lineCruiser], what: 'mixed guns, balanced defence' },
  { id: 'DRD', name: 'Dreadnoughts', pack: [dreadnought], what: 'few huge mixed-gun ships, no flak or PD' },
  { id: 'MIX', name: 'Combined arms', pack: [lineCruiser, lineDestroyer, flakEscort, pdEscort], what: 'cruiser + line destroyer + flak escort + PD escort' },
];

const packCost = (pack: DuelDesign[]): number => pack.reduce((a, d) => a + computeStats(d).cost, 0);

/** Whole numbers of packs for two fleets so that their total costs are as equal as possible, near the budget. */
function fleetSizes(costA: number, costB: number, budget: number): [number, number] {
  let best: [number, number] = [1, 1];
  let bestScore = Infinity;
  for (let a = 1; a <= 30; a++) {
    for (let b = 1; b <= 30; b++) {
      const ta = a * costA;
      const tb = b * costB;
      const mean = (ta + tb) / 2;
      // equal cost matters most; being near the budget is a tie-breaker that grows once we are far off it
      const off = Math.abs(mean - budget) / budget;
      const score = Math.abs(ta - tb) / mean + (off > 0.2 ? off * 0.6 : off * 0.05);
      if (score < bestScore) { bestScore = score; best = [a, b]; }
    }
  }
  return best;
}

interface Pairing { score: number; attackerWins: number; decided: number; draws: number; rounds: number; mismatch: number; sizes: string }

let seedCounter = 1;
let totalBattles = 0;

/**
 * Fight fleet A vs fleet B `n` times in total, spread over the budgets, alternating who attacks.
 * score = A's wins + half the draws, as a fraction. mismatch = average (cost A − cost B) / cost B.
 */
function fight(packA: DuelDesign[], packB: DuelDesign[], n: number, opts: { terrain?: Terrain; sizes?: [number, number] } = {}): Pairing {
  const ca = packCost(packA);
  const cb = packCost(packB);
  const plans: [number, number][] = opts.sizes ? [opts.sizes] : BUDGETS.map((b) => fleetSizes(ca, cb, b));
  let score = 0; let attackerWins = 0; let decided = 0; let draws = 0; let rounds = 0; let mismatch = 0;
  const per = Math.max(2, Math.round(n / plans.length / 2) * 2);
  for (const sizes of plans) {
    const fa = rep(sizes[0], packA).flat();
    const fb = rep(sizes[1], packB).flat();
    mismatch += (sizes[0] * ca - sizes[1] * cb) / (sizes[1] * cb) / plans.length;
    for (let i = 0; i < per; i++) {
      const flip = i % 2 === 1;
      const r = simulateDuel(flip ? fb : fa, flip ? fa : fb, (seedCounter++ * 2654435761) >>> 0, { terrain: opts.terrain });
      totalBattles++;
      rounds += r.rounds;
      if (r.winner === null) { draws++; score += 0.5; continue; }
      decided++;
      if (r.winner === 0) attackerWins++;
      if ((r.winner === 0) !== flip) score += 1;
    }
  }
  const total = per * plans.length;
  return { score: score / total, attackerWins, decided, draws, rounds: rounds / total, mismatch, sizes: plans.map((p) => `${p[0]}v${p[1]}`).join(', ') };
}

// ───────────────────────────── run the matrix ─────────────────────────────

const t0 = Date.now();
const n = ROSTER.length;
const M: Pairing[][] = ROSTER.map(() => []);
for (let i = 0; i < n; i++) {
  for (let j = i; j < n; j++) {
    const p = fight(ROSTER[i].pack, ROSTER[j].pack, BATTLES);
    M[i][j] = p;
    if (i !== j) M[j][i] = { ...p, score: 1 - p.score, mismatch: -p.mismatch / (1 + p.mismatch) };
  }
  process.stdout.write(`\r  matrix ${i + 1}/${n}`);
}
process.stdout.write('\n');

const ix = (id: string): number => ROSTER.findIndex((e) => e.id === id);
const win = (a: string, b: string): number => M[ix(a)][ix(b)].score * 100;
const overall = ROSTER.map((_, i) => (100 * M[i].reduce((s, p, j) => s + (i === j ? 0 : p.score), 0)) / (n - 1));

let attackerWins = 0; let decided = 0; let draws = 0; let roundsSum = 0; let pairs = 0;
let mirrorAttackerWins = 0; let mirrorDecided = 0;
for (let i = 0; i < n; i++) for (let j = i; j < n; j++) {
  attackerWins += M[i][j].attackerWins; decided += M[i][j].decided; draws += M[i][j].draws; roundsSum += M[i][j].rounds; pairs++;
  if (i === j) { mirrorAttackerWins += M[i][j].attackerWins; mirrorDecided += M[i][j].decided; }
}
const attackerPct = (100 * attackerWins) / decided;
const mirrorAttackerPct = (100 * mirrorAttackerWins) / mirrorDecided;

// ───────────────────────────── counter checks ─────────────────────────────

interface Check { group: string; claim: string; value: string; pass: boolean }
const checks: Check[] = [];
const pct = (x: number): string => `${x.toFixed(0)}%`;
function atLeast(group: string, claim: string, a: string, b: string, min: number): void {
  const w = win(a, b);
  checks.push({ group, claim, value: `${a} vs ${b}: ${pct(w)} (need ≥ ${min}%)`, pass: w >= min });
}
function atMost(group: string, claim: string, a: string, b: string, max: number): void {
  const w = win(a, b);
  checks.push({ group, claim, value: `${a} vs ${b}: ${pct(w)} (need ≤ ${max}%)`, pass: w <= max });
}
function between(group: string, claim: string, label: string, v: number, lo: number, hi: number): void {
  checks.push({ group, claim, value: `${label}: ${pct(v)} (need ${lo}–${hi}%)`, pass: v >= lo && v <= hi });
}

// lasers ↔ shields / armour. The tanks are the same destroyer with the same mixed guns; only their defence differs.
function gap(group: string, claim: string, good: [string, string], bad: [string, string], min: number): void {
  const g = win(good[0], good[1]);
  const w = win(bad[0], bad[1]);
  checks.push({ group, claim, value: `${good[0]} vs ${good[1]} ${pct(g)}, ${bad[0]} vs ${bad[1]} ${pct(w)} (gap ${(g - w).toFixed(0)}, need ≥ ${min})`, pass: g - w >= min });
}
gap('Lasers', 'Against shield tanks, lasers are far better than railguns', ['LAS', 'SHT'], ['RAIL', 'SHT'], 25);
gap('Lasers', 'Lasers do far better against shield tanks than against armour tanks', ['LAS', 'SHT'], ['LAS', 'ART'], 25);
atMost('Lasers', 'Lasers lose to armour-heavy designs', 'LAS', 'ART', 40);
gap('Railguns', 'Against armour tanks, railguns are far better than lasers', ['RAIL', 'ART'], ['LAS', 'ART'], 25);
gap('Railguns', 'Railguns do far better against armour tanks than against shield tanks', ['RAIL', 'ART'], ['RAIL', 'SHT'], 25);
atLeast('Railguns', 'Railguns beat armour-heavy designs', 'RAIL', 'ART', 55);
atMost('Railguns', 'Railguns lose to shield-heavy designs', 'RAIL', 'SHT', 40);

// the pure 2×2 on one hull: {laser, railgun} × {all shields, all armour}
const quad = {
  LS: [D('Laser/shield', 'destroyer', rep(3, 'laser_2'), rep(2, 'shield_2'))],
  LA: [D('Laser/armour', 'destroyer', rep(3, 'laser_2'), rep(2, 'armour_2'))],
  RS: [D('Rail/shield', 'destroyer', rep(3, 'railgun_2'), rep(2, 'shield_2'))],
  RA: [D('Rail/armour', 'destroyer', rep(3, 'railgun_2'), rep(2, 'armour_2'))],
};
const quadRows: string[] = [];
function quadCheck(a: keyof typeof quad, b: keyof typeof quad, claim: string): void {
  const w = fight(quad[a], quad[b], BATTLES).score * 100;
  quadRows.push(`| ${quad[a][0].name} vs ${quad[b][0].name} | ${pct(w)} | ${claim} |`);
  checks.push({ group: 'Layer 2×2', claim, value: `${a} vs ${b}: ${pct(w)} (need ≥ 60%)`, pass: w >= 60 });
}
quadCheck('LS', 'RS', 'both shield-heavy: lasers beat railguns');
quadCheck('RA', 'LA', 'both armour-heavy: railguns beat lasers');
quadCheck('LA', 'LS', 'both firing lasers: armour beats shields');
quadCheck('RS', 'RA', 'both firing railguns: shields beat armour');

// missiles ↔ point defence
atLeast('Missiles', 'Missiles beat gun fleets without point defence', 'MIS', 'LAS', 58);
atLeast('Missiles', 'Missiles beat gun fleets without point defence', 'MIS', 'RAIL', 58);
atLeast('Missiles', 'Missiles beat slow capital ships without point defence', 'MIS', 'CRU', 55);
atLeast('Missiles', 'Missiles beat slow capital ships without point defence', 'MIS', 'DRD', 60);
atMost('Missiles', 'Missiles are clearly blunted by point defence', 'MIS', 'PDE', 35);
{
  const drop = win('MIS', 'FLK') - win('MIS', 'PDE');
  checks.push({ group: 'Missiles', claim: 'Same escort hull: point defence instead of flak costs missiles ≥ 25 points', value: `MIS vs FLK ${pct(win('MIS', 'FLK'))} → MIS vs PDE ${pct(win('MIS', 'PDE'))} (drop ${drop.toFixed(0)})`, pass: drop >= 25 });
}

// fighters ↔ flak, and hull size
atLeast('Fighters', 'Carriers beat big ships without flak', 'CAR', 'DRD', 60);
atLeast('Fighters', 'Carriers beat big ships without flak', 'CAR', 'CRU', 60);
atMost('Fighters', 'Carriers lose badly to flak escorts', 'CAR', 'FLK', 25);
atMost('Fighters', 'Fighters struggle against small ships', 'CAR', 'SWM', 40);

// hull classes
between('Hull classes', 'Small swarm vs big ship is roughly even', 'SWM vs DRD', win('SWM', 'DRD'), 35, 65);
{
  const lines = ['SWM', 'DES', 'CRU', 'DRD'];
  for (const a of lines) {
    const others = lines.filter((b) => b !== a);
    const beatsAll = others.every((b) => win(a, b) > 55);
    checks.push({ group: 'Hull classes', claim: `${ROSTER[ix(a)].name} are not strictly best per cost`, value: others.map((b) => `vs ${b} ${pct(win(a, b))}`).join(', '), pass: !beatsAll });
  }
  const better = (a: string, b: string): string | null => {
    for (const e of ROSTER) if (e.id !== a && e.id !== b && win(a, e.id) >= 55 && win(a, e.id) - win(b, e.id) >= 15) return e.id;
    return null;
  };
  const s = better('SWM', 'DRD');
  const d = better('DRD', 'SWM');
  checks.push({ group: 'Hull classes', claim: 'The swarm has a matchup it handles far better (15+ points) than the dreadnoughts', value: s ? `vs ${s}: SWM ${pct(win('SWM', s))}, DRD ${pct(win('DRD', s))}` : 'none found', pass: !!s });
  checks.push({ group: 'Hull classes', claim: 'The dreadnoughts have a matchup they handle far better (15+ points) than the swarm', value: d ? `vs ${d}: DRD ${pct(win('DRD', d))}, SWM ${pct(win('SWM', d))}` : 'none found', pass: !!d });
}

// sides
between('Sides', 'Attacker (moves first) wins about half of all decided battles', 'attacker win rate', attackerPct, 45, 55);
between('Sides', 'Attacker wins about half of the mirror matches', 'attacker win rate (mirrors)', mirrorAttackerPct, 42, 58);

// dominance
{
  const hi = Math.max(...overall);
  const lo = Math.min(...overall);
  checks.push({ group: 'Dominance', claim: 'No design wins more than 65% overall', value: `best: ${ROSTER[overall.indexOf(hi)].id} ${pct(hi)}`, pass: hi <= 65 });
  for (const e of ROSTER) {
    const beaten = ROSTER.filter((o) => o.id !== e.id && win(e.id, o.id) <= 45).map((o) => o.id);
    const beats = ROSTER.filter((o) => o.id !== e.id && win(e.id, o.id) >= 58).map((o) => o.id);
    checks.push({ group: 'Dominance', claim: `${e.name}: at least one bad matchup and one good one`, value: `loses to ${beaten.join(', ') || '—'}; beats ${beats.join(', ') || '—'}`, pass: beaten.length > 0 && beats.length > 0 });
  }
}

// ───────────────────────────── eras ─────────────────────────────

const eraNames = ['Chemical', 'Fusion', 'Antimatter', 'Exotic'];
const eraDesign = (t: number): DuelDesign => D(`${eraNames[t - 1]} destroyer`, 'destroyer', [`laser_${t}`, `railgun_${t}`, `laser_${t}`], [`shield_${t}`, `armour_${t}`]);
const eraRows: string[] = [];
for (let t = 1; t <= 3; t++) {
  const older = [eraDesign(t)];
  const newer = [eraDesign(t + 1)];
  const equalCost = fight(newer, older, BATTLES);
  const shipForShip = fight(newer, older, BATTLES, { sizes: [4, 4] });
  const eq = equalCost.score * 100;
  const sfs = shipForShip.score * 100;
  eraRows.push(`| ${eraNames[t]} vs ${eraNames[t - 1]} | ${packCost(newer)} vs ${packCost(older)} | ${pct(sfs)} | ${equalCost.sizes} | ${pct(eq)} |`);
  checks.push({ group: 'Eras', claim: `${eraNames[t]} parts are clearly better ship for ship than ${eraNames[t - 1]}`, value: `4 v 4: ${pct(sfs)} (need ≥ 85%)`, pass: sfs >= 85 });
  checks.push({ group: 'Eras', claim: `…but not free: at equal cost the older fleet still has a chance`, value: `equal cost: ${pct(eq)} (need 40–85%)`, pass: eq >= 40 && eq <= 85 });
}

// ───────────────────────────── terrain (information only) ─────────────────────────────

const asteroidDefence = (() => {
  let defenderWins = 0; let total = 0;
  for (const id of ['DES', 'LAS', 'MIS']) {
    const p = fight(ROSTER[ix(id)].pack, ROSTER[ix(id)].pack, BATTLES, { terrain: 'asteroids' });
    defenderWins += p.decided - p.attackerWins; total += p.decided;
  }
  return (100 * defenderWins) / total;
})();

// ───────────────────────────── report ─────────────────────────────

const seconds = ((Date.now() - t0) / 1000).toFixed(0);
const passed = checks.filter((c) => c.pass).length;
const L: string[] = [];
L.push('# Balance report');
L.push('');
L.push('_Generated by `npm run balance` (sim/balance.ts). Do not edit by hand — rerun the simulator._');
L.push('');
L.push(`**${passed} of ${checks.length} checks pass.** ${totalBattles.toLocaleString('en-US')} battles simulated in ${seconds} s (${BATTLES} per pairing).`);
L.push('');
L.push('## Method');
L.push('');
L.push(`- Every fleet below is built from fusion-era parts. Each pairing is fought at three fleet budgets (about ${BUDGETS.join(', ')} production). Fleets are whole numbers of ships, so at each budget the simulator picks the fleet sizes whose total costs match most closely; using three budgets averages out the rounding (pairings that still miss by more than 4% are listed under the matrix).`);
L.push(`- Each pairing is fought ${BATTLES} times in total with \`simulateDuel\` — the real tactical engine with the battle AI on both sides, on a fresh random battlefield each time — and the two fleets take turns being the attacker (who moves first).`);
L.push('- A win counts 1, a draw (30-round limit) ½. The battle AI may retreat a hopeless attack; that counts as a loss.');
L.push('- All numbers are reproducible: the seeds are fixed.');
L.push('');
L.push('## The fleets');
L.push('');
L.push('| Id | Fleet | Ships in one pack | Pack cost | Power | Notes |');
L.push('|---|---|---|---:|---:|---|');
for (const e of ROSTER) {
  const ships = e.pack.map((d) => `${d.name} (${HULLS[d.hullId].name}: ${[...d.weapons, ...d.utilities].map((c) => COMPONENTS[c].name).join(', ')})`);
  const uniq = [...new Set(ships)].map((s) => { const c = ships.filter((x) => x === s).length; return c > 1 ? `${c}× ${s}` : s; });
  L.push(`| ${e.id} | ${e.name} | ${uniq.join(' + ')} | ${packCost(e.pack)} | ${e.pack.reduce((a, d) => a + computeStats(d).power, 0)} | ${e.what} |`);
}
L.push('');
L.push('## Matchup matrix');
L.push('');
L.push('Win % of the ROW fleet against the COLUMN fleet at equal cost. The diagonal is a mirror match (always ≈ 50 by construction).');
L.push('');
L.push(`| | ${ROSTER.map((e) => e.id).join(' | ')} | **Overall** |`);
L.push(`|---|${ROSTER.map(() => '---:').join('|')}|---:|`);
for (let i = 0; i < n; i++) {
  const cells = M[i].map((p, j) => (i === j ? `_${(p.score * 100).toFixed(0)}_` : (p.score * 100).toFixed(0)));
  const flag = overall[i] > 65 ? ' ⚠ high' : overall[i] < 35 ? ' ⚠ low' : '';
  L.push(`| **${ROSTER[i].id}** | ${cells.join(' | ')} | **${overall[i].toFixed(0)}**${flag} |`);
}
L.push('');
const off: string[] = [];
for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
  if (Math.abs(M[i][j].mismatch) > 0.04) off.push(`${ROSTER[i].id} vs ${ROSTER[j].id} (packs ${M[i][j].sizes}; ${ROSTER[i].id} cost ${M[i][j].mismatch > 0 ? '+' : ''}${(M[i][j].mismatch * 100).toFixed(0)}%)`);
}
L.push(off.length ? `Pairings whose fleet costs differ by more than 4% on average: ${off.join('; ')}.` : 'Every pairing matched fleet costs within 4% on average.');
L.push('');
L.push(`Average battle length: ${(roundsSum / pairs).toFixed(1)} rounds. Draws: ${draws} of ${decided + draws} matrix battles.`);
L.push('');
L.push('## Overall win rate per fleet');
L.push('');
L.push('Average over all other fleets. Anything above 65% or below 35% is flagged.');
L.push('');
L.push('| Fleet | Overall | Best matchup | Worst matchup | Flag |');
L.push('|---|---:|---|---|---|');
for (const i of overall.map((_, k) => k).sort((a, b) => overall[b] - overall[a])) {
  let best = -1; let worst = -1;
  for (let j = 0; j < n; j++) {
    if (j === i) continue;
    if (best < 0 || M[i][j].score > M[i][best].score) best = j;
    if (worst < 0 || M[i][j].score < M[i][worst].score) worst = j;
  }
  const flag = overall[i] > 65 ? '⚠ dominant' : overall[i] < 35 ? '⚠ weak' : '';
  L.push(`| ${ROSTER[i].name} (${ROSTER[i].id}) | ${overall[i].toFixed(0)}% | ${ROSTER[best].id} ${(M[i][best].score * 100).toFixed(0)}% | ${ROSTER[worst].id} ${(M[i][worst].score * 100).toFixed(0)}% | ${flag} |`);
}
L.push('');
L.push('## Counter checks');
L.push('');
L.push('| | Group | Claim | Result |');
L.push('|---|---|---|---|');
for (const c of checks) L.push(`| ${c.pass ? 'PASS' : '**FAIL**'} | ${c.group} | ${c.claim} | ${c.value} |`);
L.push('');
L.push('### The layer 2×2');
L.push('');
L.push('Four destroyer designs that differ only in gun type and in which layer their two defence slots buy, all at the same cost:');
L.push('');
L.push('| Matchup | Win % of the first | What it shows |');
L.push('|---|---:|---|');
L.push(...quadRows);
L.push('');
L.push('### Sides and terrain');
L.push('');
L.push(`- The attacker moves first and wins **${attackerPct.toFixed(1)}%** of all decided matrix battles (${mirrorAttackerPct.toFixed(1)}% of the mirror matches).`);
L.push(`- In an asteroid field (defenders get +${ASTEROID_DEFENCE_BONUS} evasion and there is cover everywhere) the defender wins **${asteroidDefence.toFixed(0)}%** of mirror matches — holding an asteroid field is worth it. (Information only, not a check.)`);
L.push('');
L.push('### Eras');
L.push('');
L.push('The same destroyer (2 lasers, 1 railgun, 1 shield, 1 armour) built with the parts of each era.');
L.push('');
L.push('| Newer vs older | Ship cost | Newer wins, 4 ships vs 4 | Fleet sizes at equal cost (three budgets) | Newer wins at equal cost |');
L.push('|---|---|---:|---|---:|');
L.push(...eraRows);
L.push('');
L.push('## Rules in force');
L.push('');
L.push('| | vs shields | vs armour | vs hull |');
L.push('|---|---:|---:|---:|');
L.push('| Laser | ×1.5 | ×0.5 | ×1 |');
L.push('| Railgun | ×0.5 | ×1.5 | ×1 |');
L.push('| Missile, fighter | ×1 | ×1 | ×1 |');
L.push('');
L.push(`- Point defence: ${Math.round(PD_INTERCEPT * 100)}% chance per point to shoot a missile down (${(PD_AREA_INTERCEPT * 100).toFixed(1)}% per point for covering an adjacent friend), capped at 85%.`);
L.push(`- Flak: each point removes ${Math.round(FLAK_REDUCTION * 100)}% of fighter damage (${(FLAK_AREA_REDUCTION * 100).toFixed(1)}% per point when covering an adjacent friend), capped at 85%.`);
L.push(`- Fighters: ×${FIGHTER_BIG_BONUS} against hull size 4+ (cruiser, carrier, dreadnought, platform), ×${FIGHTER_SMALL_PENALTY} against size 1–2 (scout, frigate).`);
L.push('- Flank hits: +25% damage, 25% skips shields. Rear hits: +50%, 50% skips shields.');
L.push('');
L.push(TUNING_NOTES());
L.push('');

const report = L.join('\n');
const outPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'BALANCE.md');
if (!process.env.NOWRITE) writeFileSync(outPath, report);

// console summary
const pad = (s: string, w: number): string => s.padStart(w);
console.log(`      ${ROSTER.map((e) => pad(e.id, 5)).join('')}   all`);
for (let i = 0; i < n; i++) console.log(`${ROSTER[i].id.padEnd(6)}${M[i].map((p) => pad((p.score * 100).toFixed(0), 5)).join('')} ${pad(overall[i].toFixed(0), 5)}`);
console.log('');
for (const c of checks) if (!c.pass) console.log(`FAIL  [${c.group}] ${c.claim} — ${c.value}`);
for (const r of eraRows) console.log(r);
console.log(`${passed}/${checks.length} checks pass · attacker ${attackerPct.toFixed(1)}% · asteroid defender ${asteroidDefence.toFixed(0)}% · ${totalBattles} battles · ${seconds}s${process.env.NOWRITE ? '' : ' · wrote BALANCE.md'}`);
if (passed < checks.length) process.exitCode = 1;

/** Hand-written part of the report: what was changed while tuning, and what the numbers mean for design. */
function TUNING_NOTES(): string {
  return `## Tuning log

What changed from the first-draft numbers, and why. (Only numbers were changed; no ids, entries or fields.)

| What | Before → after | Why |
|---|---|---|
| Hull points of bigger hulls | destroyer 100/40/40 → 196/12/12, cruiser 170/70/70 → 380/25/25, carrier 220/60/80 → 495/30/50, dreadnought 360/140/140 → 1060/70/70, platform 150/60/60 → 350/25/25 (hull/armour/shields) | At equal cost a frigate swarm beat every bigger hull 90–100% of the time: small hulls carry far more guns per cost. Big hulls now pay that back in staying power. |
| Built-in armour and shields | cut to a small share of every hull; frigate 60/20/20 → 82/6/6, scout 30/5/10 → 42/2/6 | With thick built-in layers every ship was "balanced" whatever was fitted, so the laser/railgun choice barely mattered. Now the utility slots decide whether a ship is a shield ship or an armour ship. |
| Shield and armour parts | 15/30/50/80 → 26/40/65/100 | Same reason: defence slots must visibly shape the ship. Tier 1 was raised a little extra so fusion is not a walk-over at equal cost. |
| Frigate and scout evasion | 15 → 12, 25 → 22 | Swarms were still ahead after the hull changes. |
| Lasers | 10/16/24/34 → 12/18/26/37 | Mono-laser fleets were the weakest thing in the lab. |
| Railguns | 14/22/32/46 → 14/22/32/45, cost 12/22/36/54 → 12/20/33/50 | About 12% more damage per shot than lasers pays for the short range; slightly cheaper than lasers. |
| Missiles | 22/34/50/70 → 23/36/53/74 | Kept in step with the gun buffs. |
| Fighters | 20/30/42 → 26/38/53; bonus vs big hulls ×1.5 → ×${FIGHTER_BIG_BONUS} | Carriers lost to everything that was not a dreadnought. More base damage, smaller big-ship bonus: still deadly to capital ships, no longer helpless against destroyers. |
| Point defence | 30% → ${Math.round(PD_INTERCEPT * 100)}% per point | Two points of PD made missile fleets win 0% of the time. Still a hard counter, a little less absolute. |
| Platform utility slots | 2 → 3 | Room for point defence + shield + armour as research unlocks them. |
| Asteroid-field defender bonus | 15 → ${ASTEROID_DEFENCE_BONUS} evasion | With 15 the defender won 93% of mirror matches in asteroids (cover already favours whoever sits still). |
| Deployment | each side starts 0 or 1 column in from its edge, at random | With a fixed distance the side that moved second always got the first full volley (defender won ~57% of gun fights). |

## What the numbers say

- **The triangle works where it should.** In the layer 2×2 the right gun against the right layer wins by a wide margin, missiles tear up fleets without point defence and are stopped cold by it, carriers kill capital ships and die to flak and to small ships.
- **Counters are sharp.** Fleet battles snowball (a side that falls behind loses guns), so a 10–15% edge in efficiency already gives 70–90% wins. Wrong-gun matchups (lasers into armour tanks, railguns into shield tanks) are close to hopeless — by design the multipliers are ×1.5 against ×0.5, a threefold swing.
- **Mixed laser + railgun batteries are the safe generalist** (Line destroyers, Frigate swarm, Line cruisers). Lasers strip the shields and the railguns then hit armour, so a mixed battery is never caught on the wrong layer. A single-gun fleet is a gamble: it only pays off against a matching, lopsided defence, which is why Laser boats and Railgun brawlers sit near the bottom of the overall table, and why "LAS vs SHT" is close to even rather than a laser win (the shield tanks carry mixed guns and shoot at the laser boats' balanced defence). The laser-vs-shield and railgun-vs-armour claims are therefore checked as gaps (the right gun does 25+ points better than the wrong one) and in the 2×2.
- **What beats the generalists** is the other half of the triangle: missiles (unless they bring point defence), carriers against the big ones (unless they bring flak) — and escorts cost them a defence slot. No fleet in the lab is above 65% overall and every fleet has an opponent that beats it.
- **Results near 50% are noisy and touchy.** A cell is ±3 points from sampling, and whole-ship rounding of fleet sizes can move a close matchup by more than that; treat anything between 40 and 60 as "even".
- **Hull classes:** frigates, destroyers, cruisers and dreadnoughts with the same kind of loadout are within a few points of each other at equal cost in the fusion to exotic eras. With chemical-era parts small hulls are ahead (parts are cheap, so the hull price dominates) — which is when small hulls are all anyone has. Scouts are deliberately poor fighters.`;
}
