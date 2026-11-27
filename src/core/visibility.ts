/**
 * Fog of war. Owned by the GALAXY & MOVEMENT agent.
 *
 * Rules (DESIGN.md §4.2):
 *  - every non-empty fleet and every owned system is a sensor source with a range;
 *  - a hex within range of a source is visible — no line-of-sight tracing;
 *  - a NEBULA hex is only visible from distance <= 1, and a fleet sitting in a nebula has range 1;
 *  - a cloaked fleet is only seen by a viewer with a sensor source within distance 1.
 *
 * Module-private bookkeeping lives in state.ext.visibility (which foreign fleets each player could
 * see at the last computation, so 'enemy_spotted' fires once per sighting).
 */
import { BUILDINGS } from './data/buildings';
import { DIFFICULTY } from './data/rules';
import { atWar } from './diplomacy';
import { distance, key, keyOf } from './hex';
import { fleetCloaked, fleetSensorRange } from './movement';
import { playerBonuses } from './research';
import { addEvent } from './state';
import type { Fleet, GameState, Hex, HexKey, Id, PlayerId, StarSystem } from './types';

/** Sensor range of a colony before buildings and techs. */
export const COLONY_SENSOR_RANGE = 2;

interface VisibilityExt {
  /** seen[pid][fleetId] = 1 for every foreign fleet pid could see at its last computation */
  seen: Record<number, Record<Id, 1>>;
}

function ext(state: GameState): VisibilityExt {
  let e = state.ext.visibility as VisibilityExt | undefined;
  if (!e || typeof e !== 'object' || !e.seen) {
    e = { seen: {} };
    state.ext.visibility = e;
  }
  return e;
}

/** Sensor range of an owned system: base + sensor buildings + tech bonus. */
export function systemSensorRange(state: GameState, system: StarSystem): number {
  if (system.owner === null) return 0;
  let range = COLONY_SENSOR_RANGE + playerBonuses(state, system.owner).sensorRange;
  for (const b of system.colony?.buildings ?? []) range += BUILDINGS[b]?.sensorRange ?? 0;
  return range;
}

export interface SensorSource { hex: Hex; range: number }

/** Everything of this player's that can see: non-empty fleets and owned systems, nebula rule applied. */
export function sensorSources(state: GameState, pid: PlayerId): SensorSource[] {
  const out: SensorSource[] = [];
  for (const id in state.fleets) {
    const f = state.fleets[id];
    if (f.owner !== pid || f.shipIds.length === 0) continue;
    const inNebula = state.tiles[key(f.hex)]?.terrain === 'nebula';
    out.push({ hex: f.hex, range: inNebula ? 1 : fleetSensorRange(state, f) });
  }
  for (const id in state.systems) {
    const s = state.systems[id];
    if (s.owner === pid) out.push({ hex: s.hex, range: systemSensorRange(state, s) });
  }
  return out;
}

function computeVisible(state: GameState, pid: PlayerId): Record<HexKey, 1> {
  const visible: Record<HexKey, 1> = {};
  const player = state.players[pid];
  if (!player.alive) return visible;

  // rule constant (off on every difficulty today): the AI sees the whole map
  if (!player.isHuman && DIFFICULTY[state.settings.difficulty]?.aiOmniscient) {
    for (const k in state.tiles) visible[k] = 1;
    return visible;
  }

  for (const src of sensorSources(state, pid)) {
    const range = Math.max(0, Math.floor(src.range));
    for (let dq = -range; dq <= range; dq++) {
      const lo = Math.max(-range, -dq - range);
      const hi = Math.min(range, -dq + range);
      for (let dr = lo; dr <= hi; dr++) {
        const k = keyOf(src.hex.q + dq, src.hex.r + dr);
        const tile = state.tiles[k];
        if (!tile) continue;
        if (tile.terrain === 'nebula' && (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2 > 1) continue;
        visible[k] = 1;
      }
    }
  }
  return visible;
}

/** Does this player have a fleet or colony on or next to the hex? (needed to see cloaked fleets) */
function hasSourceNextTo(state: GameState, pid: PlayerId, hex: Hex): boolean {
  for (const id in state.fleets) {
    const f = state.fleets[id];
    if (f.owner === pid && f.shipIds.length > 0 && distance(f.hex, hex) <= 1) return true;
  }
  for (const id in state.systems) {
    const s = state.systems[id];
    if (s.owner === pid && distance(s.hex, hex) <= 1) return true;
  }
  return false;
}

/** Record that two players have met; tells each side once. */
function meet(state: GameState, a: PlayerId, b: PlayerId, hex: Hex): void {
  const pa = state.players[a];
  const pb = state.players[b];
  if (!pa || !pb || a === b) return;
  if (!pa.contacts.includes(b)) {
    pa.contacts.push(b);
    addEvent(state, a, 'first_contact', `First contact: we have encountered the ${pb.name}.`, hex);
  }
  if (!pb.contacts.includes(a)) {
    pb.contacts.push(a);
    addEvent(state, b, 'first_contact', `First contact: the ${pa.name} have found us.`, hex);
  }
}

function recomputeFor(state: GameState, pid: PlayerId): void {
  const player = state.players[pid];
  if (!player) return;
  const visible = computeVisible(state, pid);
  player.visible = visible;
  for (const k in visible) player.explored[k] = 1;

  // last-known owners + contact through colonies
  for (const id in state.systems) {
    const s = state.systems[id];
    if (!visible[key(s.hex)]) continue;
    const intel = player.systemIntel[id];
    if (!intel || intel.owner !== s.owner) player.systemIntel[id] = { owner: s.owner, turn: state.turn };
    else intel.turn = state.turn;
    if (s.owner !== null && s.owner !== pid) meet(state, pid, s.owner, s.hex);
  }

  // foreign fleets: contact + "enemy spotted" for newly sighted fleets of players we are at war with
  const store = ext(state);
  const before = store.seen[pid] ?? {};
  const now: Record<Id, 1> = {};
  const spotted: Record<number, { count: number; hex: Hex }> = {};
  for (const id in state.fleets) {
    const f = state.fleets[id];
    if (f.owner === pid || f.shipIds.length === 0 || !canSeeFleet(state, pid, f)) continue;
    now[id] = 1;
    meet(state, pid, f.owner, f.hex);
    if (!before[id] && atWar(state, pid, f.owner)) {
      if (spotted[f.owner]) spotted[f.owner].count += 1;
      else spotted[f.owner] = { count: 1, hex: f.hex };
    }
  }
  store.seen[pid] = now;

  // only humans read notifications; one line per enemy faction keeps the log readable
  if (player.isHuman) {
    for (const owner in spotted) {
      const { count, hex } = spotted[owner];
      const name = state.players[Number(owner)]?.name ?? 'Unknown';
      addEvent(state, pid, 'enemy_spotted', count === 1 ? `Enemy fleet spotted: ${name}.` : `${count} enemy fleets spotted: ${name}.`, hex);
    }
  }
}

/**
 * Recompute `player.visible`, add to `player.explored`, refresh `systemIntel`, update `contacts`
 * and raise 'enemy_spotted' / 'first_contact' events. All players when pid is omitted.
 * Call after anything moves, is built, destroyed or changes owner.
 */
export function recomputeVisibility(state: GameState, pid?: PlayerId): void {
  if (pid !== undefined) {
    recomputeFor(state, pid);
    return;
  }
  for (const p of state.players) recomputeFor(state, p.id);
}

/** Is the hex inside this player's current sensor coverage? */
export function isVisible(state: GameState, pid: PlayerId, hex: Hex): boolean {
  return state.players[pid]?.visible[key(hex)] === 1;
}
export function isExplored(state: GameState, pid: PlayerId, hex: Hex): boolean {
  return state.players[pid]?.explored[key(hex)] === 1;
}

/** Can this player currently see this fleet? (own fleets: always; nebula and cloak rules apply to others) */
export function canSeeFleet(state: GameState, pid: PlayerId, fleet: Fleet): boolean {
  if (fleet.owner === pid) return true;
  // nebula hexes are only ever marked visible from distance <= 1, so the nebula rule is already in `visible`
  if (!isVisible(state, pid, fleet.hex)) return false;
  if (fleetCloaked(state, fleet)) return hasSourceNextTo(state, pid, fleet.hex);
  return true;
}

/** Every fleet of other players that `pid` can currently see. The AI and the map renderer must use this, never state.fleets directly. */
export function visibleForeignFleets(state: GameState, pid: PlayerId): Fleet[] {
  const out: Fleet[] = [];
  for (const id in state.fleets) {
    const f = state.fleets[id];
    if (f.owner !== pid && f.shipIds.length > 0 && canSeeFleet(state, pid, f)) out.push(f);
  }
  return out;
}
