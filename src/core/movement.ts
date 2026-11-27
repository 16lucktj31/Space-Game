/** STUB — owned by the GALAXY & MOVEMENT agent. Fleets on the galaxy map. */
import type { Fleet, GameState, Hex, HexKey, Id, PlayerId, Ship } from './types';

export interface MoveResult {
  /** hexes actually entered this call, in order */
  moved: Hex[];
  /** arrived | out_of_moves (rest of path stored on fleet.path) | battle (a PendingBattle was created or auto-resolved) | blocked (no path) */
  outcome: 'arrived' | 'out_of_moves' | 'battle' | 'blocked';
  /** set when outcome === 'battle' and the battle is still pending (human involved) */
  pendingBattleId?: Id;
}

/** Slowest ship's speed. 0 for an empty fleet. */
export function fleetSpeed(state: GameState, fleet: Fleet): number { void state; void fleet; return 0; }
/** Largest sensor range in the fleet (+ tech bonus). */
export function fleetSensorRange(state: GameState, fleet: Fleet): number { void state; void fleet; return 0; }
/** True if every ship in the fleet has a cloaking device. */
export function fleetCloaked(state: GameState, fleet: Fleet): boolean { void state; void fleet; return false; }

/** Cheapest path from the fleet's hex to target (excluding start, including target), ignoring movesLeft. null if unreachable. Only uses what the owner has explored for unexplored-terrain assumptions (unexplored = cost 1). */
export function findPath(state: GameState, fleetId: Id, target: Hex): Hex[] | null { void state; void fleetId; void target; return null; }

/** Hexes the fleet can reach THIS turn → movement cost. For highlighting. */
export function reachableHexes(state: GameState, fleetId: Id): Record<HexKey, number> { void state; void fleetId; return {}; }

/**
 * Order a fleet to move to target. Moves as far as movesLeft allows, stores the rest in fleet.path.
 * Entering a hex holding fleets/platforms of a player the owner is at WAR with creates a battle:
 * the fleet stops on the hex before; if a human is involved a PendingBattle is queued (state.pendingBattles),
 * otherwise it is auto-resolved at once via combat.resolvePendingAuto.
 * Entering an undefended enemy system (at war) with an armed ship captures it (economy.captureSystem).
 * Always recomputes visibility for the owner.
 */
export function moveFleet(state: GameState, fleetId: Id, target: Hex): MoveResult { void state; void fleetId; void target; return { moved: [], outcome: 'blocked' }; }

/** Continue stored multi-turn paths for every fleet of this player (called at the start of end-turn processing). */
export function continueFleetPaths(state: GameState, pid: PlayerId): void { void state; void pid; }

/** Give every fleet of every player (or one player) its full movement points back. */
export function resetMoves(state: GameState, pid?: PlayerId): void { void state; void pid; }

/** Create an empty-handed ship of this design in a NEW fleet at hex (full health). Used for starting ships and by the build queue. */
export function spawnShip(state: GameState, owner: PlayerId, designId: Id, hex: Hex): Ship { void state; void owner; void designId; void hex; throw new Error('not implemented'); }

/** Merge fleet `fromId` into `intoId` (same owner, same hex). movesLeft becomes the lower of the two. */
export function mergeFleets(state: GameState, intoId: Id, fromId: Id): boolean { void state; void intoId; void fromId; return false; }
/** Move the given ships out into a new fleet on the same hex. Returns the new fleet id, or null if invalid. */
export function splitFleet(state: GameState, fleetId: Id, shipIds: Id[]): Id | null { void state; void fleetId; void shipIds; return null; }

/** Remove a ship from the game (and its fleet if now empty). Does NOT touch player stats. */
export function removeShip(state: GameState, shipId: Id): void { void state; void shipId; }
/** Voluntarily scrap a ship. */
export function disbandShip(state: GameState, shipId: Id): void { void state; void shipId; }

/** Can this fleet claim the system it is sitting on? (has an outpost ship, system unowned) */
export function canClaim(state: GameState, fleetId: Id): boolean { void state; void fleetId; return false; }
/** Use up one outpost ship to found a colony here (economy.foundColony). */
export function claimSystem(state: GameState, fleetId: Id): boolean { void state; void fleetId; return false; }

/** End-of-turn black hole effects: pull fleets within range one hex closer, damage adjacent ships. */
export function applyBlackHoles(state: GameState): void { void state; }
