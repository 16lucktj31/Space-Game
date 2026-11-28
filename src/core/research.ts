/**
 * Tech tree logic (tech data lives in data/techs.ts). Owned by the RESEARCH, DIPLOMACY & SAVES agent.
 *
 * How research works:
 *  - `player.research.current` is the tech being researched, `progress` the points invested in it,
 *    `queue` what comes next.
 *  - Progress is PER TECH: switching away from a half-finished tech banks its points in
 *    `state.ext.research.progress[pid][techId]`; switching back restores them. Nothing is wasted by switching.
 *  - Choosing a tech whose prerequisites are missing queues the missing chain first, in a valid order.
 *  - Overflow from a finished tech carries into the next queued tech. With nothing selected, points are lost
 *    (the human gets one 'info' reminder).
 */
import { BUILDINGS, PROJECTS } from './data/buildings';
import { COMPONENTS } from './data/components';
import { HULLS } from './data/hulls';
import { TECHS, TECH_LIST } from './data/techs';
import { addEvent } from './state';
import type { GameState, Player, PlayerId, TechBonus, TechDef, TechId } from './types';

// ───────────────────────────── module-private saved data ─────────────────────────────

interface ResearchExt {
  /** banked points for techs that were started and then switched away from */
  progress: Record<number, Record<TechId, number>>;
  /** true once the "pick some research" reminder has been shown (reset when research is chosen) */
  reminded: Record<number, boolean>;
  /** overflow points kept when a tech finishes with nothing queued; spent on the next tech */
  spare?: Record<number, number>;
}

function ext(state: GameState): ResearchExt {
  if (!state.ext) state.ext = {};
  let e = state.ext.research as ResearchExt | undefined;
  if (!e || typeof e !== 'object') { e = { progress: {}, reminded: {} }; state.ext.research = e; }
  if (!e.progress) e.progress = {};
  if (!e.reminded) e.reminded = {};
  return e;
}

function bank(state: GameState, pid: PlayerId): Record<TechId, number> {
  const e = ext(state);
  if (!e.progress[pid]) e.progress[pid] = {};
  return e.progress[pid];
}

// ───────────────────────────── queries ─────────────────────────────

/** Summed bonuses from every tech the player has researched (all fields present, 0 when none). */
export function playerBonuses(state: GameState, pid: PlayerId): Required<TechBonus> {
  const out: Required<TechBonus> = { creditsPct: 0, productionPct: 0, researchPct: 0, sensorRange: 0, repairRate: 0, buildingSlots: 0 };
  const player = state.players[pid];
  if (!player) return out;
  for (const id of player.research.researched) {
    const b = TECHS[id]?.bonus;
    if (!b) continue;
    out.creditsPct += b.creditsPct ?? 0;
    out.productionPct += b.productionPct ?? 0;
    out.researchPct += b.researchPct ?? 0;
    out.sensorRange += b.sensorRange ?? 0;
    out.repairRate += b.repairRate ?? 0;
    out.buildingSlots += b.buildingSlots ?? 0;
  }
  return out;
}

export function getTech(id: TechId): TechDef | undefined { return TECHS[id]; }
export function isResearched(player: Player, id: TechId): boolean { return player.research.researched.includes(id); }

/** Prerequisites met and not yet researched. */
export function canResearch(player: Player, id: TechId): boolean {
  const t = TECHS[id];
  if (!t || isResearched(player, id)) return false;
  return t.prereqs.every((p) => isResearched(player, p));
}

export function availableTechs(player: Player): TechDef[] {
  return TECH_LIST.filter((t) => canResearch(player, t.id));
}

/**
 * Everything still needed to get `id`: its unresearched prerequisites in a valid research order, then `id`
 * itself. Empty if the tech is unknown or already researched.
 */
export function researchChain(player: Player, id: TechId): TechId[] {
  const out: TechId[] = [];
  const visit = (tid: TechId): void => {
    const t = TECHS[tid];
    if (!t || isResearched(player, tid) || out.includes(tid)) return;
    for (const p of t.prereqs) visit(p);
    out.push(tid);
  };
  visit(id);
  return out;
}

/** Research points still needed for `id` including all missing prerequisites (ignores banked progress). */
export function chainCost(player: Player, id: TechId): number {
  return researchChain(player, id).reduce((a, t) => a + TECHS[t].cost, 0);
}

/** Points already invested in a tech (current progress, or banked progress from before a switch). */
export function techProgress(state: GameState, pid: PlayerId, id: TechId): number {
  const player = state.players[pid];
  if (!player) return 0;
  if (player.research.current === id) return player.research.progress;
  return bank(state, pid)[id] ?? 0;
}

/** Human-readable list of what a tech gives, e.g. ["Destroyer hull", "+10% Production"]. */
export function describeUnlocks(tech: TechDef): string[] {
  const out: string[] = [];
  for (const h of tech.unlocks.hulls ?? []) out.push(`${HULLS[h]?.name ?? h} hull`);
  for (const c of tech.unlocks.components ?? []) out.push(COMPONENTS[c]?.name ?? c);
  for (const b of tech.unlocks.buildings ?? []) out.push(`${BUILDINGS[b]?.name ?? b} building`);
  for (const p of tech.unlocks.projects ?? []) out.push(`${PROJECTS[p]?.name ?? p} project`);
  const b = tech.bonus;
  if (b) {
    if (b.creditsPct) out.push(`+${b.creditsPct}% Credits`);
    if (b.productionPct) out.push(`+${b.productionPct}% Production`);
    if (b.researchPct) out.push(`+${b.researchPct}% Research`);
    if (b.sensorRange) out.push(`+${b.sensorRange} sensor range`);
    if (b.buildingSlots) out.push(`+${b.buildingSlots} building slot${b.buildingSlots > 1 ? 's' : ''}`);
    if (b.repairRate) out.push(`+${Math.round(b.repairRate * 100)}% repair per turn at colonies`);
  }
  return out;
}

/** Turns to finish at the given research per turn (Infinity if 0). Counts progress only when `id` is current. */
export function turnsToResearch(player: Player, id: TechId, researchPerTurn: number): number {
  const t = TECHS[id];
  if (!t) return Infinity;
  if (isResearched(player, id)) return 0;
  const done = player.research.current === id ? player.research.progress : 0;
  const left = Math.max(0, t.cost - done);
  if (left === 0) return 1;
  if (!(researchPerTurn > 0)) return Infinity;
  return Math.max(1, Math.ceil(left / researchPerTurn));
}

export interface ResearchProgress {
  current: TechId | null;
  progress: number;
  cost: number;
  /** turns until the current tech completes (Infinity with no research income, 0 with nothing selected) */
  turnsLeft: number;
}

/** What the top bar shows. `researchPerTurn` defaults to the player's last income report. */
export function researchProgress(state: GameState, pid: PlayerId, researchPerTurn?: number): ResearchProgress {
  const player = state.players[pid];
  const cur = player?.research.current ?? null;
  const t = cur ? TECHS[cur] : undefined;
  if (!player || !cur || !t) return { current: null, progress: 0, cost: 0, turnsLeft: 0 };
  const rpt = researchPerTurn ?? player.lastIncome?.research ?? 0;
  return { current: cur, progress: player.research.progress, cost: t.cost, turnsLeft: turnsToResearch(player, cur, rpt) };
}

// ───────────────────────────── choosing research ─────────────────────────────

/** Change the current tech, banking the old one's progress and restoring the new one's. */
function switchCurrent(state: GameState, player: Player, next: TechId | null): void {
  const r = player.research;
  if (r.current === next) return;
  const b = bank(state, player.id);
  if (r.current && r.progress > 0 && !isResearched(player, r.current)) b[r.current] = r.progress;
  r.current = next;
  r.progress = next ? (b[next] ?? 0) : 0;
  if (next) delete b[next];
}

/** Expand a wish-list into a valid order (missing prerequisites inserted, duplicates and finished techs dropped) and apply it. */
function applyPlan(state: GameState, player: Player, wanted: (TechId | null)[]): void {
  const plan: TechId[] = [];
  for (const id of wanted) {
    if (!id) continue;
    for (const c of researchChain(player, id)) if (!plan.includes(c)) plan.push(c);
  }
  switchCurrent(state, player, plan[0] ?? null);
  player.research.queue = plan.slice(1);
  if (plan.length) ext(state).reminded[player.id] = false;
}

/**
 * Research this tech now. Missing prerequisites are queued in front of it automatically (the first of them
 * becomes current). The previous current tech is dropped from the plan but keeps its progress for later;
 * the rest of the queue stays after the new tech. Returns false for unknown or already-researched techs.
 */
export function setResearch(state: GameState, pid: PlayerId, id: TechId): boolean {
  const player = state.players[pid];
  if (!player || !TECHS[id] || isResearched(player, id)) return false;
  applyPlan(state, player, [id, ...player.research.queue]);
  return true;
}

/** Add a tech (and any missing prerequisites) to the END of the queue; starts it if nothing is being researched. */
export function queueResearch(state: GameState, pid: PlayerId, id: TechId): boolean {
  const player = state.players[pid];
  if (!player || !TECHS[id] || isResearched(player, id)) return false;
  applyPlan(state, player, [player.research.current, ...player.research.queue, id]);
  return true;
}

/**
 * Remove a tech from the plan (current or queued) together with every planned tech that depends on it.
 * If it was current, the next queued tech takes over. Returns false if it was not planned.
 */
export function unqueueResearch(state: GameState, pid: PlayerId, id: TechId): boolean {
  const player = state.players[pid];
  if (!player) return false;
  const plan = [player.research.current, ...player.research.queue].filter((x): x is TechId => !!x);
  if (!plan.includes(id)) return false;
  const kept = plan.filter((t) => t !== id && !researchChain(player, t).includes(id));
  applyPlan(state, player, kept);
  return true;
}

/** Stop researching and empty the queue (progress on the current tech is kept for later). */
export function clearResearch(state: GameState, pid: PlayerId): void {
  const player = state.players[pid];
  if (!player) return;
  applyPlan(state, player, []);
}

// ───────────────────────────── completing research ─────────────────────────────

function pushUnique<T>(list: T[], items: readonly T[] | undefined): void {
  if (!items) return;
  for (const it of items) if (!list.includes(it)) list.push(it);
}

function complete(state: GameState, player: Player, tech: TechDef, announce: boolean): void {
  if (!isResearched(player, tech.id)) player.research.researched.push(tech.id);
  pushUnique(player.unlockedComponents, tech.unlocks.components);
  pushUnique(player.unlockedHulls, tech.unlocks.hulls);
  pushUnique(player.unlockedBuildings, tech.unlocks.buildings);
  pushUnique(player.unlockedProjects, tech.unlocks.projects);
  delete bank(state, player.id)[tech.id];
  if (announce) {
    const gains = describeUnlocks(tech);
    addEvent(state, player.id, 'research_done',
      `Research complete: ${tech.name}.${gains.length ? ` Unlocked: ${gains.join(', ')}.` : ''}`);
  }
}

/**
 * Add research points; completes techs (unlocking components/hulls/buildings/projects, raising
 * 'research_done' events) and carries overflow into the next queued tech. With nothing selected the
 * points are lost and the human is reminded once.
 */
export function processResearch(state: GameState, pid: PlayerId, points: number): void {
  const player = state.players[pid];
  if (!player) return;
  const r = player.research;
  // repair a stale plan (e.g. a tech was granted while queued)
  if ((r.current && !canResearch(player, r.current)) || (!r.current && r.queue.length)) {
    applyPlan(state, player, [r.current, ...r.queue]);
  }
  if (!r.current) {
    const e = ext(state);
    if (player.isHuman && !e.reminded[pid] && availableTechs(player).length > 0) {
      e.reminded[pid] = true;
      addEvent(state, pid, 'info', 'Your scientists are idle. Choose a technology to research.');
    }
    return;
  }
  if (!(points > 0)) return;
  const e2 = ext(state);
  const spare = e2.spare?.[pid] ?? 0;
  if (spare > 0 && e2.spare) e2.spare[pid] = 0;
  r.progress += points + spare;
  let guard = TECH_LIST.length + 1;
  while (r.current && guard-- > 0) {
    const tech = TECHS[r.current];
    if (!tech) { applyPlan(state, player, r.queue); continue; }
    if (r.progress < tech.cost) break;
    const overflow = r.progress - tech.cost;
    r.progress = 0;
    r.current = null;
    complete(state, player, tech, true);
    applyPlan(state, player, r.queue);
    if (r.current) r.progress += overflow;
    else if (overflow > 0) (ext(state).spare ??= {})[pid] = overflow;
  }
}

/** Instantly grant a tech with all its unlocks (used by setup/tests/cheats). No event, prerequisites not required. */
export function grantTech(state: GameState, pid: PlayerId, id: TechId): void {
  const player = state.players[pid];
  const tech = TECHS[id];
  if (!player || !tech) return;
  const r = player.research;
  if (r.current === id) { r.current = null; r.progress = 0; }
  complete(state, player, tech, false);
  applyPlan(state, player, [r.current, ...r.queue]);
}
