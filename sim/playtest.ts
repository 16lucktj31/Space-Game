/**
 * Headless full-game playtest: every seat (the "human" one included) is played by the AI.
 *
 *   npm run playtest                                   a default batch of games
 *   npm run playtest -- <seed> [size] [aiCount] [difficulty] [maxTurns] [games] [-v]
 *       e.g.  npm run playtest -- ORION-7 medium 3 normal 400 1 -v
 *
 * For each game it reports the winner, victory type and turn, a compact per-faction table (-v, or
 * always for a single game), wars / battles / captures / eliminations, AI turn times and anomalies
 * (AI exceptions, brain-dead factions, invalid state, stalled games). Exit code 1 if any game has an
 * error-level anomaly.
 */
import { resolvePendingAuto } from '../src/core/combat';
import { BUILDINGS } from '../src/core/data/buildings';
import { HULLS } from '../src/core/data/hulls';
import { TECHS } from '../src/core/data/techs';
import { runAiTurn } from '../src/core/ai';
import { getMemory } from '../src/core/ai/memory';
import { pactAcceptance, peaceAcceptance, pendingProposals, respondToProposal } from '../src/core/diplomacy';
import { bankruptTurns, buildOptions, maxBuildingSlots } from '../src/core/economy';
import { key } from '../src/core/hex';
import { deserialize, serialize } from '../src/core/save';
import { createGame } from '../src/core/setup';
import { getDesign } from '../src/core/state';
import { endTurn, finishTurn } from '../src/core/turn';
import type { Difficulty, GalaxySize, GameState, Personality, VictoryType } from '../src/core/types';

// ───────────────────────────── state validation ─────────────────────────────

/** Structural checks on a GameState. Returns a list of problems (empty = valid). */
export function validateState(state: GameState): string[] {
  const out: string[] = [];
  const bad = (msg: string): void => { if (out.length < 40) out.push(msg); };
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

  // JSON safety: only plain objects, arrays, strings, finite numbers, booleans, null
  const walk = (v: unknown, path: string, depth: number): void => {
    if (v === null) return;
    const t = typeof v;
    if (t === 'string' || t === 'boolean') return;
    if (t === 'number') { if (!Number.isFinite(v as number)) bad(`non-finite number at ${path}`); return; }
    if (t !== 'object') { bad(`non-JSON value (${t}) at ${path}`); return; }
    if (depth > 12) { bad(`too deep at ${path}`); return; }
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${path}[${i}]`, depth + 1)); return; }
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) { bad(`non-plain object at ${path}`); return; }
    for (const k in v as Record<string, unknown>) walk((v as Record<string, unknown>)[k], `${path}.${k}`, depth + 1);
  };
  walk(state, 'state', 0);

  if (!num(state.turn) || state.turn < 1) bad(`bad turn ${state.turn}`);
  if (!Number.isInteger(state.rngState)) bad('rngState is not an integer');

  for (const id in state.ships) {
    const s = state.ships[id];
    const f = state.fleets[s.fleetId];
    if (!f) bad(`ship ${id} references missing fleet ${s.fleetId}`);
    else {
      if (!f.shipIds.includes(id)) bad(`ship ${id} not listed in its fleet ${f.id}`);
      if (f.owner !== s.owner) bad(`ship ${id} owner differs from fleet ${f.id}`);
    }
    if (!getDesign(state, s.designId)) bad(`ship ${id} references missing design ${s.designId}`);
    if (!num(s.hull) || s.hull <= 0) bad(`ship ${id} hull ${s.hull}`);
    if (!num(s.armour) || s.armour < 0) bad(`ship ${id} armour ${s.armour}`);
    if (!state.players[s.owner]?.alive) bad(`ship ${id} belongs to dead/missing player ${s.owner}`);
  }
  for (const id in state.fleets) {
    const f = state.fleets[id];
    if (f.shipIds.length === 0) bad(`fleet ${id} has no ships`);
    for (const sid of f.shipIds) if (!state.ships[sid]) bad(`fleet ${id} lists missing ship ${sid}`);
    if (new Set(f.shipIds).size !== f.shipIds.length) bad(`fleet ${id} lists a ship twice`);
    const tile = state.tiles[key(f.hex)];
    if (!tile) bad(`fleet ${id} is off the map at ${key(f.hex)}`);
    else if (tile.terrain === 'blackhole') bad(`fleet ${id} is inside a black hole`);
    if (!num(f.movesLeft) || f.movesLeft < 0) bad(`fleet ${id} movesLeft ${f.movesLeft}`);
  }
  for (const id in state.systems) {
    const s = state.systems[id];
    if ((s.owner === null) !== (s.colony === null)) bad(`system ${id}: owner/colony mismatch`);
    if (s.owner === null || !s.colony) continue;
    if (!state.players[s.owner]?.alive) bad(`system ${id} owned by dead/missing player ${s.owner}`);
    for (const b of s.colony.buildings) if (!BUILDINGS[b]) bad(`system ${id} has unknown building ${b}`);
    if (s.colony.buildings.length > maxBuildingSlots(state, s) + 3) bad(`system ${id} has far more buildings than slots`);
    for (const q of s.colony.queue) {
      if (!num(q.cost) || q.cost <= 0 || !num(q.progress) || q.progress < 0) bad(`system ${id} queue item ${q.id} bad cost/progress`);
    }
  }
  for (const p of state.players) {
    if (!num(p.credits) || p.credits < 0) bad(`player ${p.id} credits ${p.credits}`);
    if (!num(p.research.progress) || p.research.progress < 0) bad(`player ${p.id} research progress ${p.research.progress}`);
    if (p.research.current && p.research.researched.includes(p.research.current)) bad(`player ${p.id} is researching a finished tech`);
    for (const t of p.research.researched) if (!TECHS[t]) bad(`player ${p.id} researched unknown tech ${t}`);
    if (new Set(p.research.researched).size !== p.research.researched.length) bad(`player ${p.id} researched a tech twice`);
    for (const d of p.designs) if (!HULLS[d.hullId]) bad(`player ${p.id} design ${d.id} has unknown hull`);
    let colonies = 0;
    for (const id in state.systems) if (state.systems[id].owner === p.id) colonies++;
    if (p.alive && colonies === 0 && state.phase !== 'gameover') bad(`player ${p.id} is alive with no colonies`);
    if (!p.alive && colonies > 0) bad(`player ${p.id} is dead but owns colonies`);
    if (p.alive && p.capitalSystemId && state.systems[p.capitalSystemId]?.owner !== p.id) bad(`player ${p.id} capital is not theirs`);
  }
  for (const b of state.pendingBattles) {
    if (b.attackerFleetIds.length === 0) bad(`pending battle ${b.id} has no attackers`);
    for (const fid of b.attackerFleetIds) if (!state.fleets[fid]) bad(`pending battle ${b.id} references missing fleet ${fid}`);
  }
  for (const k in state.diplomacy) {
    const st = state.diplomacy[k].status;
    if (st !== 'war' && st !== 'peace' && st !== 'pact') bad(`diplomacy ${k} has status ${st}`);
  }
  return out;
}

// ───────────────────────────── driving a game ─────────────────────────────

function resolveBattles(state: GameState): void {
  let guard = 200;
  while (state.pendingBattles.length > 0 && guard-- > 0) {
    const id = state.pendingBattles[0].id;
    try { resolvePendingAuto(state, id); } catch { /* fall through to the filter */ }
    state.pendingBattles = state.pendingBattles.filter((b) => b.id !== id);
  }
}

/** The stand-in human answers AI offers the way an AI of its personality would. */
function answerProposals(state: GameState): void {
  for (const p of pendingProposals(state, 0)) {
    const a = p.kind === 'peace' ? peaceAcceptance(state, p.from, 0) : pactAcceptance(state, p.from, 0);
    respondToProposal(state, p.id, a.accepts);
  }
}

/**
 * Play one full round with the AI in every seat (seat 0 included). Returns the milliseconds the
 * seat-0 AI turn took (a clean single-faction measurement) and the time of the whole round.
 */
export function playRound(state: GameState): { aiMs: number; roundMs: number } {
  const t0 = performance.now();
  let aiMs = 0;
  if (state.phase === 'player' && state.players[0]?.alive && state.players[0].isHuman) {
    answerProposals(state);
    const a = performance.now();
    runAiTurn(state, 0);
    aiMs = performance.now() - a;
    resolveBattles(state);
  }
  if (state.phase === 'player') endTurn(state);
  if (state.phase === 'battles' || (state.phase !== 'gameover' && state.pendingBattles.length > 0)) {
    resolveBattles(state);
    if (state.phase === 'battles') finishTurn(state);
  }
  return { aiMs, roundMs: performance.now() - t0 };
}

export interface GameOptions {
  seed: string; size: GalaxySize; aiCount: number; difficulty: Difficulty; maxTurns: number;
  /** personality for the AI standing in for the human (default: rotates with the seed) */
  seat0?: Personality;
  /** true: seat 0 is flagged as a real AI player (no human at all) so the game only ends by a real victory */
  allAi?: boolean;
  verbose?: boolean;
  log?: (line: string) => void;
}

export interface FactionReport {
  id: number; name: string; personality: Personality; alive: boolean;
  colonies: number; maxColonies: number; coloniesAt40: number; techsAt80: number; rpAt80: number; warshipsAt50: number; warshipsAt100: number; bankruptWorst: number; aiBattles: number; captured: number; aiAttackShips: number; aiDefendShips: number; platformsPerColony: number; ships: number; techs: number; credits: number;
  battles: number; platforms: number; maxWarships: number; shipsBuilt: number; warsDeclared: number;
}

export interface GameReport {
  options: GameOptions;
  winner: number | null; winnerName: string; winnerPersonality: Personality | null; type: VictoryType | null; turn: number;
  wars: number; battles: number; captures: number; eliminations: number;
  avgAiMs: number; maxAiMs: number; avgRoundMs: number; maxRoundMs: number;
  factions: FactionReport[];
  errors: string[];
  warnings: string[];
}

const PERSONALITIES: Personality[] = ['warlord', 'turtle', 'coloniser', 'scientist'];

export function playGame(opts: GameOptions): GameReport {
  const log = opts.log ?? (() => undefined);
  const state = createGame({
    seed: opts.seed, galaxySize: opts.size, aiCount: opts.aiCount, difficulty: opts.difficulty,
    playerName: 'Terran Alliance', playerColor: '#4db8ff', tutorial: false,
  });
  let h = 0;
  for (const ch of opts.seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const taken = state.players.map((p) => p.personality);
  const seat0 = opts.seat0 ?? PERSONALITIES.find((p) => !taken.includes(p)) ?? PERSONALITIES[h % 4];
  getMemory(state.players[0]).personality = seat0;
  if (opts.allAi) { state.players[0].isHuman = false; state.players[0].personality = seat0; }
  const persOf = (i: number): Personality => state.players[i].personality ?? seat0;

  const errors: string[] = [];
  const warnings: string[] = [];
  const err = (m: string): void => { if (errors.length < 30 && !errors.includes(m)) errors.push(m); };
  const warn = (m: string): void => { if (warnings.length < 30 && !warnings.includes(m)) warnings.push(m); };

  const n = state.players.length;
  const maxColonies = new Array<number>(n).fill(1);
  const coloniesAt40 = new Array<number>(n).fill(0);
  const techsAt80 = new Array<number>(n).fill(-1);
  const rpAt80 = new Array<number>(n).fill(-1);
  const warAt50 = new Array<number>(n).fill(-1);
  const warAt100 = new Array<number>(n).fill(-1);
  const platRatioSum = new Array<number>(n).fill(0);
  const platRatioN = new Array<number>(n).fill(0);
  const maxWarships = new Array<number>(n).fill(0);
  const maxPlatforms = new Array<number>(n).fill(0);
  const bankruptRun = new Array<number>(n).fill(0);
  const worstBankrupt = new Array<number>(n).fill(0);
  const emptyQueueRun: Record<string, number> = {};
  const fleetStill: Record<string, { k: string; since: number }> = {};
  const warState: Record<string, boolean> = {};
  let wars = 0;
  let captures = 0;
  const capturesBy: number[] = new Array<number>(n).fill(0);
  let lastEvent = 0;
  let aiTotal = 0; let aiMax = 0; let aiCount = 0;
  let roundTotal = 0; let roundMax = 0; let rounds = 0;
  let savedOnce = false;

  const snapshot = (): { colonies: number[]; ships: number[]; warships: number[]; platforms: number[] } => {
    const colonies = new Array<number>(n).fill(0);
    const ships = new Array<number>(n).fill(0);
    const warships = new Array<number>(n).fill(0);
    const platforms = new Array<number>(n).fill(0);
    for (const id in state.systems) {
      const s = state.systems[id];
      if (s.owner === null) continue;
      colonies[s.owner]++;
      for (const b of s.colony?.buildings ?? []) if (BUILDINGS[b]?.platform) platforms[s.owner]++;
    }
    for (const id in state.ships) {
      const s = state.ships[id];
      ships[s.owner]++;
      const d = getDesign(state, s.designId);
      if (d && d.hullId !== 'scout' && d.hullId !== 'outpost') warships[s.owner]++;
    }
    return { colonies, ships, warships, platforms };
  };

  if (opts.verbose) {
    log(`  factions: ${state.players.map((p, i) => `${i}:${p.name} (${persOf(i)})`).join(', ')}; systems ${Object.keys(state.systems).length}`);
    log('  turn | ' + state.players.map((p) => `${p.name.split(' ')[0].padEnd(8)} col/shp/tech/cred`).join(' | '));
  }

  while (!state.winner && state.phase !== 'gameover' && state.turn <= opts.maxTurns) {
    const turn = state.turn;
    let t: { aiMs: number; roundMs: number };
    try {
      t = playRound(state);
    } catch (e) {
      err(`turn ${turn}: turn loop threw: ${String((e as Error)?.stack ?? e).slice(0, 400)}`);
      break;
    }
    if (opts.allAi) t.aiMs = t.roundMs / Math.max(1, state.players.filter((p) => p.alive).length);
    if (t.aiMs > 0) { aiTotal += t.aiMs; aiCount++; aiMax = Math.max(aiMax, t.aiMs); }
    roundTotal += t.roundMs; rounds++; roundMax = Math.max(roundMax, t.roundMs);

    // events: AI failures reported by the turn loop, captures
    for (const ev of state.events) {
      const num = Number(ev.id.replace(/^\D+/, ''));
      if (!(num > lastEvent)) continue;
      if (ev.type === 'info' && ev.text.includes('hesitated')) err(`turn ${turn}: ${ev.text}`);
      if (ev.type === 'system_captured') { captures++; capturesBy[ev.player] = (capturesBy[ev.player] ?? 0) + 1; }
    }
    lastEvent = state.nextId;
    for (const p of state.players) {
      const m = p.ai as { errors?: number; lastError?: string } | null;
      if (m && (m.errors ?? 0) > 0) { err(`turn ${turn}: AI error for ${p.name}: ${m.lastError}`); m.errors = 0; }
    }
    for (const k in state.diplomacy) {
      const w = state.diplomacy[k].status === 'war';
      if (w && !warState[k]) wars++;
      warState[k] = w;
    }

    const snap = snapshot();
    for (const p of state.players) {
      const i = p.id;
      maxColonies[i] = Math.max(maxColonies[i], snap.colonies[i]);
      maxWarships[i] = Math.max(maxWarships[i], snap.warships[i]);
      maxPlatforms[i] = Math.max(maxPlatforms[i], snap.platforms[i]);
      if (state.turn === 40) coloniesAt40[i] = snap.colonies[i];
      // fleet sizes are reported for healthy factions: alive with at least 5 colonies at that point
      if (state.turn === 50 && p.alive && snap.colonies[i] >= 5) warAt50[i] = snap.warships[i];
      if (state.turn === 100 && p.alive && snap.colonies[i] >= 5) warAt100[i] = snap.warships[i];
      if (state.turn === 80 && p.alive) {
        techsAt80[i] = p.research.researched.length;
        rpAt80[i] = p.research.researched.reduce((a, t) => a + (TECHS[t]?.cost ?? 0), 0);
      }
      if (p.alive && state.turn >= 40 && snap.colonies[i] > 0) { platRatioSum[i] += snap.platforms[i] / snap.colonies[i]; platRatioN[i]++; }
      if (!p.alive) continue;
      bankruptRun[i] = bankruptTurns(state, i) > 0 ? bankruptRun[i] + 1 : 0;
      worstBankrupt[i] = Math.max(worstBankrupt[i], bankruptRun[i]);
      if (!p.research.current && p.research.researched.length < Object.keys(TECHS).length) warn(`${p.name} had no research selected on turn ${turn}`);
    }
    // colonies with a free slot and an empty queue
    for (const id in state.systems) {
      const s = state.systems[id];
      if (s.owner === null || !s.colony || s.colony.queue.length > 0) { delete emptyQueueRun[id]; continue; }
      emptyQueueRun[id] = (emptyQueueRun[id] ?? 0) + 1;
      if (emptyQueueRun[id] === 12 && buildOptions(state, id).some((o) => o.available && o.kind === 'building' && ['mine', 'research_lab', 'trade_hub'].includes(o.ref))) {
        warn(`${state.players[s.owner].name}: queue at ${s.name} empty for 12 turns with useful buildings available (turn ${turn})`);
      }
    }
    // fleets that never move: outposts and explorers should always be doing something
    for (const id in state.fleets) {
      const f = state.fleets[id];
      const k = key(f.hex);
      const rec = fleetStill[id];
      if (!rec || rec.k !== k) { fleetStill[id] = { k, since: state.turn }; continue; }
      const role = (state.players[f.owner].ai as { roles?: Record<string, { kind: string; task: string }> } | null)?.roles?.[id];
      const still = state.turn - rec.since;
      if (role?.kind === 'outpost' && still === 40) warn(`${state.players[f.owner].name}: outpost ship idle for 40 turns (turn ${turn})`);
      if (role?.kind === 'scout' && role.task === 'explore' && still === 25) warn(`${state.players[f.owner].name}: exploring scout stuck for 25 turns (turn ${turn})`);
      if (role?.kind === 'war' && role.task === 'attack' && still === 25) warn(`${state.players[f.owner].name}: attacking fleet stuck for 25 turns (turn ${turn})`);
    }
    for (const id in fleetStill) if (!state.fleets[id]) delete fleetStill[id];

    if (state.turn % 10 === 0 || state.winner) {
      for (const problem of validateState(state)) err(`turn ${turn}: invalid state: ${problem}`);
    }
    if (!savedOnce && (state.turn >= 60 || state.winner)) {
      savedOnce = true;
      try {
        const json = serialize(state);
        const back = serialize(deserialize(json));
        if (back !== json) err(`turn ${turn}: save round-trip changed the state`);
      } catch (e) {
        err(`turn ${turn}: save round-trip threw: ${String(e)}`);
      }
    }
    if (opts.verbose && (state.turn % 25 === 0 || state.winner)) {
      log(`  ${String(state.turn).padStart(4)} | ` + state.players.map((p, i) => (p.alive
        ? `${String(snap.colonies[i]).padStart(2)}/${String(snap.ships[i]).padStart(3)}/${String(p.research.researched.length).padStart(2)}/${String(Math.round(p.credits)).padStart(5)} n${Math.round(p.lastIncome.net)} p${Math.round(p.lastIncome.production)} r${Math.round(p.lastIncome.research)}`
        : '      (dead)     ').padEnd(34)).join(' | '));
    }
  }

  const counter = (p: { ai: unknown }, k: string): number => ((p.ai as { counters?: Record<string, number> } | null)?.counters?.[k]) ?? 0;
  const snap = snapshot();
  const factions: FactionReport[] = state.players.map((p, i) => ({
    id: i, name: p.name, personality: persOf(i), alive: p.alive,
    colonies: snap.colonies[i], maxColonies: maxColonies[i], coloniesAt40: coloniesAt40[i] || snap.colonies[i], techsAt80: techsAt80[i], rpAt80: rpAt80[i], warshipsAt50: warAt50[i], warshipsAt100: warAt100[i], bankruptWorst: worstBankrupt[i],
    aiBattles: counter(p, 'battles'), captured: capturesBy[i] ?? 0, aiAttackShips: counter(p, 'attackShips'), aiDefendShips: counter(p, 'defendShips'),
    platformsPerColony: platRatioN[i] ? platRatioSum[i] / platRatioN[i] : 0, ships: snap.ships[i],
    techs: p.research.researched.length, credits: Math.round(p.credits),
    battles: p.stats.battlesWon + p.stats.battlesLost, platforms: maxPlatforms[i], maxWarships: maxWarships[i], shipsBuilt: p.stats.shipsBuilt,
    warsDeclared: (p.ai as { counters?: { warsDeclared?: number } } | null)?.counters?.warsDeclared ?? 0,
  }));
  const turns = state.turn;
  for (const f of factions) {
    if (turns >= 60 && f.maxColonies <= 1) warn(`${f.name} (${f.personality}) never expanded`);
    if (turns >= 40 && f.techs === 0) err(`${f.name} (${f.personality}) never researched anything`);
    if (turns >= 80 && f.maxWarships === 0) warn(`${f.name} (${f.personality}) never built a warship`);
    if (worstBankrupt[f.id] >= 8) warn(`${f.name} (${f.personality}) was bankrupt for ${worstBankrupt[f.id]} turns in a row`);
  }
  if (!state.winner) err(`no winner after ${opts.maxTurns} turns`);
  let battles = 0;
  for (const p of state.players) battles += p.stats.battlesWon;
  const w = state.winner;
  return {
    options: opts,
    winner: w ? w.player : null, winnerName: w ? state.players[w.player].name : '-', winnerPersonality: w ? persOf(w.player) : null,
    type: w ? w.type : null, turn: state.turn,
    wars, battles, captures, eliminations: state.players.filter((p) => !p.alive).length,
    avgAiMs: aiCount ? aiTotal / aiCount : 0, maxAiMs: aiMax, avgRoundMs: rounds ? roundTotal / rounds : 0, maxRoundMs: roundMax,
    factions, errors, warnings,
  };
}

// ───────────────────────────── command line ─────────────────────────────

function main(): void {
  const args = process.argv.slice(2);
  const verboseFlag = args.includes('-v');
  const allAi = args.includes('--allai');
  const pos = args.filter((a) => !a.startsWith('-'));
  const runs: GameOptions[] = [];
  if (pos.length > 0) {
    const seed = pos[0];
    const size = (['small', 'medium', 'large'].includes(pos[1]) ? pos[1] : 'medium') as GalaxySize;
    const aiCount = Math.max(1, Math.min(4, Number(pos[2]) || 3));
    const difficulty = (['easy', 'normal', 'hard'].includes(pos[3]) ? pos[3] : 'normal') as Difficulty;
    const maxTurns = Number(pos[4]) || 400;
    const games = Math.max(1, Number(pos[5]) || 1);
    for (let i = 0; i < games; i++) runs.push({ seed: games > 1 ? `${seed}-${i + 1}` : seed, size, aiCount, difficulty, maxTurns, allAi });
  } else {
    const plan: [string, GalaxySize, number, Difficulty][] = [
      ['ORION-1', 'medium', 3, 'normal'], ['VEGA-2', 'medium', 3, 'normal'], ['LYRA-3', 'medium', 4, 'normal'],
      ['DRACO-4', 'medium', 2, 'normal'], ['CYGNUS-5', 'small', 2, 'normal'], ['HYDRA-6', 'small', 3, 'hard'],
      ['PERSEUS-7', 'small', 4, 'easy'], ['ANTARES-8', 'large', 4, 'normal'], ['RIGEL-9', 'large', 3, 'hard'],
      ['SIRIUS-10', 'medium', 3, 'easy'], ['ALTAIR-11', 'medium', 4, 'hard'], ['CORVUS-12', 'large', 2, 'normal'],
    ];
    for (const [seed, size, aiCount, difficulty] of plan) runs.push({ seed, size, aiCount, difficulty, maxTurns: 400, allAi });
  }
  const verbose = verboseFlag || runs.length === 1;
  const reports: GameReport[] = [];
  for (const r of runs) {
    console.log(`▶ ${r.seed} · ${r.size} · ${r.aiCount} AI · ${r.difficulty}${r.allAi ? ' · all-AI' : ''}`);
    const rep = playGame({ ...r, verbose, log: (l) => console.log(l) });
    reports.push(rep);
    console.log(`  → ${rep.winner === null ? 'NO WINNER' : `${rep.winnerName} (${rep.winnerPersonality}) wins by ${rep.type}`} on turn ${rep.turn}`
      + ` · wars ${rep.wars} · battles ${rep.battles} · captures ${rep.captures} · eliminated ${rep.eliminations}`
      + ` · AI turn ${rep.avgAiMs.toFixed(1)} ms avg / ${rep.maxAiMs.toFixed(0)} ms max · round ${rep.avgRoundMs.toFixed(1)} / ${rep.maxRoundMs.toFixed(0)} ms`);
    if (verbose) {
      for (const f of rep.factions) {
        console.log(`    ${f.name.padEnd(18)} ${f.personality.padEnd(9)} ${f.alive ? 'alive' : 'dead '} colonies ${f.colonies} (max ${f.maxColonies}, t40 ${f.coloniesAt40})`
          + ` techs ${f.techs} ships built ${f.shipsBuilt} battles ${f.battles} platforms ${f.platforms} wars declared ${f.warsDeclared}`);
      }
    }
    for (const e of rep.errors) console.log(`  ✖ ${e}`);
    for (const w of rep.warnings) console.log(`  ⚠ ${w}`);
  }

  if (reports.length > 1) {
    console.log('\nseed         size    AIs diff    winner                type       turn  wars battles captures');
    for (const r of reports) {
      console.log(`${r.options.seed.padEnd(12)} ${r.options.size.padEnd(7)} ${String(r.options.aiCount).padEnd(3)} ${r.options.difficulty.padEnd(7)} `
        + `${`${r.winnerName} (${r.winnerPersonality ?? '-'})`.padEnd(21).slice(0, 34)} ${(r.type ?? '-').padEnd(10)} ${String(r.turn).padStart(4)} ${String(r.wars).padStart(5)} ${String(r.battles).padStart(7)} ${String(r.captures).padStart(8)}`);
    }
    const by: Record<string, { n: number; battles: number; plat: number; platN: number; col40: number; techs: number; t80: number; rp80: number; t80n: number; wars: number; wins: number; alive: number }> = {};
    for (const r of reports) {
      for (const f of r.factions) {
        const b = (by[f.personality] ??= { n: 0, battles: 0, plat: 0, platN: 0, col40: 0, techs: 0, t80: 0, rp80: 0, t80n: 0, wars: 0, wins: 0, alive: 0 });
        b.n++; b.battles += f.battles / Math.max(1, r.turn) * 100; b.col40 += f.coloniesAt40; b.techs += f.techs; b.wars += f.warsDeclared;
        if (f.platformsPerColony > 0 || f.maxColonies > 0) { b.plat += f.platformsPerColony; b.platN++; }
        if (f.techsAt80 >= 0) { b.t80 += f.techsAt80; b.rp80 += f.rpAt80; b.t80n++; }
        if (f.alive) b.alive++;
        if (r.winner === f.id) b.wins++;
      }
    }
    console.log('\npersonality  seats wins survived  battles/100t  wars-declared  platforms/colony  colonies@40  techs@80  RP@80  techs@end   (averages)');
    for (const p of Object.keys(by)) {
      const b = by[p];
      const a = (x: number, d = b.n): string => (x / Math.max(1, d)).toFixed(1).padStart(6);
      console.log(`${p.padEnd(12)} ${String(b.n).padStart(5)} ${String(b.wins).padStart(4)} ${String(b.alive).padStart(8)}  ${a(b.battles)}        ${a(b.wars)}         ${a(b.plat, b.platN)}            ${a(b.col40)}       ${a(b.t80, b.t80n)}  ${String(Math.round(b.rp80 / Math.max(1, b.t80n))).padStart(5)}    ${a(b.techs)}`);
    }
    const fl: Record<string, { w50: number; n50: number; w100: number; n100: number; b: number; a: number; d: number; cap: number; seats: number }> = {};
    let tb = 0; let ta = 0; let td = 0; let bankrupt = 0;
    for (const r of reports) {
      for (const f of r.factions) {
        const x = (fl[f.personality] ??= { w50: 0, n50: 0, w100: 0, n100: 0, b: 0, a: 0, d: 0, cap: 0, seats: 0 });
        x.cap += f.captured; x.seats++;
        if (f.warshipsAt50 >= 0) { x.w50 += f.warshipsAt50; x.n50++; }
        if (f.warshipsAt100 >= 0) { x.w100 += f.warshipsAt100; x.n100++; }
        x.b += f.aiBattles; x.a += f.aiAttackShips; x.d += f.aiDefendShips;
        tb += f.aiBattles; ta += f.aiAttackShips; td += f.aiDefendShips;
        if (f.bankruptWorst >= 8) bankrupt++;
      }
    }
    console.log('\n(fleet sizes: factions alive with 5+ colonies at that turn)\npersonality  warships@T50  warships@T100  attacker ships/battle  defenders seen/battle  colonies captured/game');
    for (const p of Object.keys(fl)) {
      const x = fl[p];
      console.log(`${p.padEnd(12)} ${(x.w50 / Math.max(1, x.n50)).toFixed(1).padStart(8)} (n=${x.n50}) ${(x.w100 / Math.max(1, x.n100)).toFixed(1).padStart(8)} (n=${x.n100})   ${(x.a / Math.max(1, x.b)).toFixed(1).padStart(8)}              ${(x.d / Math.max(1, x.b)).toFixed(1).padStart(8)}        ${(x.cap / Math.max(1, x.seats)).toFixed(1).padStart(6)}`);
    }
    console.log(`battle sides: attackers ${(ta / Math.max(1, tb)).toFixed(1)} ships, defenders (ships + platforms seen beforehand) ${(td / Math.max(1, tb)).toFixed(1)} over ${tb} AI-started battles · factions bankrupt 8+ turns in a row: ${bankrupt}`);
    const types: Record<string, number> = {};
    for (const r of reports) types[r.type ?? 'none'] = (types[r.type ?? 'none'] ?? 0) + 1;
    const ai = reports.reduce((a, r) => a + r.avgAiMs, 0) / reports.length;
    console.log(`\nvictories: ${Object.entries(types).map(([k, v]) => `${k} ${v}`).join(', ')} · mean AI turn ${ai.toFixed(1)} ms · slowest AI turn ${Math.max(...reports.map((r) => r.maxAiMs)).toFixed(0)} ms`);
  }
  if (reports.some((r) => r.errors.length > 0)) process.exitCode = 1;
}

const entry = process.argv[1] ?? '';
if (/playtest\.(ts|js|mjs)$/.test(entry)) main();
