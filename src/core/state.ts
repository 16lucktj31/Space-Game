/** Small shared helpers for reading/writing GameState. Owned by the lead. */
import { key } from './hex';
import type {
  EventType, Fleet, GameEvent, GameState, Hex, Id, Player, PlayerId, Ship, ShipDesign, StarSystem, Tile,
} from './types';

export function newId(state: GameState, prefix: string): Id {
  state.nextId += 1;
  return `${prefix}${state.nextId}`;
}

export const getPlayer = (state: GameState, id: PlayerId): Player => state.players[id];
export const humanPlayer = (state: GameState): Player => state.players[0];
export const alivePlayers = (state: GameState): Player[] => state.players.filter((p) => p.alive);

export const tileAt = (state: GameState, hex: Hex): Tile | undefined => state.tiles[key(hex)];

export function systemAt(state: GameState, hex: Hex): StarSystem | undefined {
  const t = state.tiles[key(hex)];
  return t?.systemId ? state.systems[t.systemId] : undefined;
}

export const allFleets = (state: GameState): Fleet[] => Object.values(state.fleets);
export const allSystems = (state: GameState): StarSystem[] => Object.values(state.systems);

export function fleetsAt(state: GameState, hex: Hex): Fleet[] {
  const out: Fleet[] = [];
  for (const id in state.fleets) {
    const f = state.fleets[id];
    if (f.hex.q === hex.q && f.hex.r === hex.r) out.push(f);
  }
  return out;
}

export const playerFleets = (state: GameState, pid: PlayerId): Fleet[] =>
  allFleets(state).filter((f) => f.owner === pid);

export const playerSystems = (state: GameState, pid: PlayerId): StarSystem[] =>
  allSystems(state).filter((s) => s.owner === pid);

export const fleetShips = (state: GameState, fleet: Fleet): Ship[] =>
  fleet.shipIds.map((id) => state.ships[id]).filter(Boolean);

/** Find a design by id. Designs live on their owner; ids are globally unique. */
export function getDesign(state: GameState, designId: Id): ShipDesign | undefined {
  for (const p of state.players) {
    const d = p.designs.find((x) => x.id === designId);
    if (d) return d;
  }
  return undefined;
}

const MAX_EVENTS = 300;

/** Add a notification for one player. The UI shows the human's events. */
export function addEvent(state: GameState, player: PlayerId, type: EventType, text: string, hex?: Hex): GameEvent {
  const ev: GameEvent = { id: newId(state, 'ev'), turn: state.turn, player, type, text };
  if (hex) ev.hex = { q: hex.q, r: hex.r };
  state.events.push(ev);
  if (state.events.length > MAX_EVENTS) state.events.splice(0, state.events.length - MAX_EVENTS);
  return ev;
}
