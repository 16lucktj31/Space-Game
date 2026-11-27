/**
 * Elimination and the three victory conditions. Owned by the RESEARCH, DIPLOMACY & SAVES agent. See DESIGN.md §10.
 *
 *  - Conquest:  only one player is left alive.
 *  - Science:   someone completed the Dyson Sphere project (economy calls recordProjectBuilt).
 *  - Dominance: someone owns at least ceil(DOMINANCE_FRACTION × all star systems).
 *  - If the human is eliminated while several AIs live on, the game still ends: the strongest AI is
 *    recorded as the winner with type 'conquest'.
 * Built projects are stored in state.ext.victory.projects[pid] = [projectId, …].
 */
import { PROJECTS } from './data/buildings';
import { DOMINANCE_FRACTION } from './data/rules';
import { FINAL_TECH } from './data/techs';
import { playerStrength } from './diplomacy';
import { removeShip } from './movement';
import { addEvent } from './state';
import type { GameState, PlayerId, VictoryType } from './types';

export interface VictoryProgress {
  conquest: { rivalsAlive: number; rivalsTotal: number };
  science: { hasTech: boolean; projectProgress: number; projectCost: number; built: boolean };
  dominance: { owned: number; total: number; needed: number };
}

interface VictoryExt { projects: Record<number, string[]> }

function ext(state: GameState): VictoryExt {
  if (!state.ext) state.ext = {};
  let e = state.ext.victory as VictoryExt | undefined;
  if (!e || typeof e !== 'object') { e = { projects: {} }; state.ext.victory = e; }
  if (!e.projects) e.projects = {};
  return e;
}

const DYSON = 'dyson_sphere';

function ownedCount(state: GameState, pid: PlayerId): number {
  let n = 0;
  for (const id in state.systems) if (state.systems[id].owner === pid) n += 1;
  return n;
}

/** Systems needed for a Dominance victory in this galaxy. */
export function dominanceTarget(state: GameState): number {
  return Math.ceil(DOMINANCE_FRACTION * Object.keys(state.systems).length);
}

/** Has this player completed the given megaproject? */
export function hasBuiltProject(state: GameState, pid: PlayerId, projectId: string): boolean {
  return (ext(state).projects[pid] ?? []).includes(projectId);
}

/** Mark players with no colonies as dead (removing their fleets) and raise 'eliminated' events. */
export function checkElimination(state: GameState): void {
  for (const p of state.players) {
    if (!p.alive || ownedCount(state, p.id) > 0) continue;
    p.alive = false;
    p.capitalSystemId = null;
    p.research.current = null;
    p.research.queue = [];

    for (const id of Object.keys(state.ships)) {
      if (state.ships[id]?.owner === p.id) removeShip(state, id);
    }
    // belt and braces: make sure nothing of theirs is left even if a ship/fleet link was broken
    for (const id of Object.keys(state.ships)) {
      if (state.ships[id].owner !== p.id) continue;
      const f = state.fleets[state.ships[id].fleetId];
      if (f) f.shipIds = f.shipIds.filter((s) => s !== id);
      delete state.ships[id];
    }
    for (const id of Object.keys(state.fleets)) {
      if (state.fleets[id].owner === p.id) delete state.fleets[id];
    }
    p.visible = {};

    state.pendingBattles = state.pendingBattles.filter((b) => b.attacker !== p.id && b.defender !== p.id);
    const d = state.ext?.diplomacy as { proposals?: { from: PlayerId; to: PlayerId }[] } | undefined;
    if (d && Array.isArray(d.proposals)) d.proposals = d.proposals.filter((x) => x.from !== p.id && x.to !== p.id);

    for (const other of state.players) {
      addEvent(state, other.id, 'eliminated',
        other.id === p.id ? 'Our last colony has fallen. Our empire is no more.' : `${p.name} has been eliminated.`);
    }
  }
}

/** Called by economy when a megaproject (the Dyson Sphere) is completed. */
export function recordProjectBuilt(state: GameState, pid: PlayerId, projectId: string): void {
  const e = ext(state);
  if (!e.projects[pid]) e.projects[pid] = [];
  if (!e.projects[pid].includes(projectId)) e.projects[pid].push(projectId);
}

const VICTORY_NAME: Record<VictoryType, string> = { conquest: 'Conquest', science: 'Science', dominance: 'Dominance' };

function declare(state: GameState, player: PlayerId, type: VictoryType, detail: string): GameState['winner'] {
  state.winner = { player, type };
  state.phase = 'gameover';
  state.pendingBattles = [];
  const name = state.players[player].name;
  for (const p of state.players) {
    addEvent(state, p.id, 'victory', p.id === player
      ? `${VICTORY_NAME[type]} victory! ${detail}`
      : `${name} has won a ${VICTORY_NAME[type]} victory. ${detail}`);
  }
  return state.winner;
}

/**
 * Set state.winner + phase 'gameover' if anyone has won. Returns the winner or null.
 * Checked in order: conquest, human defeat, science, dominance (ties go to the lowest player id).
 * Call checkElimination first.
 */
export function checkVictory(state: GameState): GameState['winner'] {
  if (state.winner) return state.winner;
  const living = state.players.filter((p) => p.alive);
  if (living.length === 0) return null;

  if (living.length === 1 && state.players.length > 1) {
    return declare(state, living[0].id, 'conquest', 'Every rival empire has fallen.');
  }

  const humans = state.players.filter((p) => p.isHuman);
  if (humans.length > 0 && humans.every((p) => !p.alive)) {
    let best = living[0];
    let bestStrength = -1;
    for (const p of living) {
      const s = playerStrength(state, p.id);
      if (s > bestStrength) { best = p; bestStrength = s; }
    }
    return declare(state, best.id, 'conquest', 'Your empire has been conquered.');
  }

  for (const p of living) {
    if (hasBuiltProject(state, p.id, DYSON)) {
      return declare(state, p.id, 'science', 'The Dyson Sphere is complete.');
    }
  }

  const total = Object.keys(state.systems).length;
  if (total > 0) {
    const needed = dominanceTarget(state);
    for (const p of living) {
      const owned = ownedCount(state, p.id);
      if (owned >= needed) return declare(state, p.id, 'dominance', `${owned} of ${total} star systems are under one flag.`);
    }
  }
  return null;
}

/** Numbers for the victory-progress panel. */
export function victoryProgress(state: GameState, pid: PlayerId): VictoryProgress {
  const player = state.players[pid];
  const rivals = state.players.filter((p) => p.id !== pid);
  const built = hasBuiltProject(state, pid, DYSON);
  const projectCost = PROJECTS.dyson_sphere.cost;
  let projectProgress = 0;
  if (built) projectProgress = projectCost;
  else {
    for (const id in state.systems) {
      const s = state.systems[id];
      if (s.owner !== pid || !s.colony) continue;
      for (const q of s.colony.queue) {
        if (q.kind === 'project' && q.ref === DYSON) projectProgress = Math.max(projectProgress, Math.min(q.progress, projectCost));
      }
    }
  }
  const hasTech = !!player && (player.unlockedProjects.includes('dyson_sphere') || player.research.researched.includes(FINAL_TECH));
  return {
    conquest: { rivalsAlive: rivals.filter((p) => p.alive).length, rivalsTotal: rivals.length },
    science: { hasTech, projectProgress, projectCost, built },
    dominance: { owned: ownedCount(state, pid), total: Object.keys(state.systems).length, needed: dominanceTarget(state) },
  };
}
