/**
 * "What still needs the player's attention this turn?" — shared by the End Turn button and the keyboard
 * shortcuts. Civ-style: research not chosen, colonies with an empty build queue, fleets with moves left
 * and no orders. Each item can be jumped to once per turn; after that it stops blocking End Turn.
 */
import { pendingBattleOf } from '../../core/movement';
import { availableTechs } from '../../core/research';
import { playerFleets, playerSystems, systemAt } from '../../core/state';
import { HUMAN, type Fleet, type GameState } from '../../core/types';
import type { UI } from '../app';
import { hudExt } from './util';

export interface AttentionItem {
  key: string;
  kind: 'research' | 'colony' | 'fleet';
  /** short button text, e.g. "Idle colony: Sol" */
  label: string;
  /** one-line explanation for the tooltip */
  detail: string;
  go(): void;
}

/** Items the player has already been taken to this turn (so the button moves on to the next one). */
let visited = new Set<string>();
let visitedTurn = -1;
let visitedGame: GameState | null = null;

function visitedSet(state: GameState): Set<string> {
  if (visitedGame !== state || visitedTurn !== state.turn) {
    visited = new Set();
    visitedGame = state;
    visitedTurn = state.turn;
  }
  return visited;
}

/** Own fleets that could still do something this turn: moves left, no stored route, not told to hold, not in a battle. */
export function idleFleets(state: GameState): Fleet[] {
  const hold = hudExt(state).hold;
  return playerFleets(state, HUMAN)
    .filter((f) => f.shipIds.length > 0 && f.movesLeft > 0 && !(f.path && f.path.length) && !hold.includes(f.id) && !pendingBattleOf(state, f.id))
    .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
}

/** Everything that needs attention, most important first (ignores what was already visited). */
export function allAttention(ui: UI): AttentionItem[] {
  const g = ui.state;
  if (!g || g.winner || g.phase !== 'player') return [];
  const out: AttentionItem[] = [];
  const me = g.players[HUMAN];
  if (!me || !me.alive) return out;

  if (!me.research.current && availableTechs(me).length > 0) {
    out.push({
      key: 'research', kind: 'research', label: 'Choose research',
      detail: 'Your scientists are idle. Pick a technology to research.',
      go: () => ui.openScreen('research'),
    });
  }
  for (const sys of playerSystems(g, HUMAN).sort((a, b) => a.name.localeCompare(b.name))) {
    if (sys.colony && sys.colony.queue.length === 0) {
      out.push({
        key: `colony:${sys.id}`, kind: 'colony', label: `Idle colony: ${sys.name}`,
        detail: `${sys.name} is not building anything. Add something to its build queue.`,
        go: () => { ui.select({ systemId: sys.id, fleetId: null }); ui.focusHex(sys.hex); },
      });
    }
  }
  const fleets = idleFleets(g);
  for (const f of fleets) {
    const at = systemAt(g, f.hex);
    out.push({
      key: `fleet:${f.id}`, kind: 'fleet', label: 'Fleet awaiting orders',
      detail: `${f.name}${at ? ` at ${at.name}` : ''} can still move this turn. Right-click the map to send it somewhere, or tell it to hold position.`,
      go: () => { ui.select({ fleetId: f.id, systemId: null }); ui.focusHex(f.hex); ui.emit('hint', 'fleet-selected'); },
    });
  }
  return out;
}

/** The next thing to look at before ending the turn, or null when the turn can simply end. */
export function nextAttention(ui: UI): AttentionItem | null {
  const g = ui.state;
  if (!g) return null;
  const seen = visitedSet(g);
  return allAttention(ui).find((a) => !seen.has(a.key)) ?? null;
}

/** Jump to an attention item and remember that the player has seen it. */
export function visitAttention(ui: UI, item: AttentionItem): void {
  if (ui.state) visitedSet(ui.state).add(item.key);
  item.go();
}

/** Select and centre the next own fleet that can still move (cycles). Returns false if there is none. */
export function selectNextIdleFleet(ui: UI): boolean {
  const g = ui.state;
  if (!g) return false;
  const fleets = idleFleets(g);
  if (fleets.length === 0) return false;
  const idx = fleets.findIndex((f) => f.id === ui.selection.fleetId);
  const next = fleets[(idx + 1) % fleets.length];
  ui.select({ fleetId: next.id, systemId: null });
  ui.focusHex(next.hex);
  ui.emit('hint', 'fleet-selected');
  return true;
}
