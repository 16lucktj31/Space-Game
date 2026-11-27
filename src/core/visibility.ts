/** STUB — owned by the GALAXY & MOVEMENT agent. Fog of war. */
import type { Fleet, GameState, Hex, PlayerId } from './types';

/**
 * Recompute `player.visible`, add to `player.explored`, refresh `systemIntel`, update `contacts`
 * and raise 'enemy_spotted' / 'first_contact' events. All players when pid is omitted.
 * Call after anything moves, is built, destroyed or changes owner.
 */
export function recomputeVisibility(state: GameState, pid?: PlayerId): void { void state; void pid; }

/** Is the hex inside this player's current sensor coverage? */
export function isVisible(state: GameState, pid: PlayerId, hex: Hex): boolean { void state; void pid; void hex; return true; }
export function isExplored(state: GameState, pid: PlayerId, hex: Hex): boolean { void state; void pid; void hex; return true; }

/** Can this player currently see this fleet? (own fleets: always; nebula and cloak rules apply to others) */
export function canSeeFleet(state: GameState, pid: PlayerId, fleet: Fleet): boolean { void state; void pid; void fleet; return true; }

/** Every fleet of other players that `pid` can currently see. The AI and the map renderer must use this, never state.fleets directly. */
export function visibleForeignFleets(state: GameState, pid: PlayerId): Fleet[] { void state; void pid; return []; }
