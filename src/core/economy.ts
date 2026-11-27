/** STUB — owned by the ECONOMY & TURN agent. Colonies, yields, build queues. */
import type { BuildingId, GameState, Id, IncomeReport, PlayerId, QueueKind, StarSystem, Yields } from './types';

export interface BuildOption {
  kind: QueueKind;
  ref: string;
  name: string;
  cost: number;
  /** estimated turns at the colony's current production (Infinity if 0) */
  turns: number;
  description: string;
  /** false + reason when shown-but-disabled (e.g. "Needs a Shipyard", "No free building slots") */
  available: boolean;
  reason?: string;
}

/** Turn an unowned system into a colony for `owner` (empty buildings, empty queue). `capital` adds a shipyard and capital yields. */
export function foundColony(state: GameState, systemId: Id, owner: PlayerId, capital?: boolean): void { void state; void systemId; void owner; void capital; }
/** Transfer a colony to a conqueror: clears the queue, destroys defence platforms and some buildings, raises events, updates attitudes, checks elimination. */
export function captureSystem(state: GameState, systemId: Id, newOwner: PlayerId): void { void state; void systemId; void newOwner; }

/** Per-turn yields of one colony after buildings, tech bonuses and difficulty modifiers. */
export function colonyYields(state: GameState, systemId: Id): Yields { void state; void systemId; return { credits: 0, production: 0, research: 0 }; }
/** Empire-wide per-turn totals (what the top bar shows). */
export function playerIncome(state: GameState, pid: PlayerId): IncomeReport { void state; void pid; return { credits: 0, production: 0, research: 0, upkeep: 0, net: 0 }; }
export function maxBuildingSlots(state: GameState, system: StarSystem): number { void state; void system; return 0; }
/** How many of this building the colony has built + queued. */
export function countBuilding(system: StarSystem, id: BuildingId, includeQueued?: boolean): number { void system; void id; void includeQueued; return 0; }
/** Number of defence platforms that will fight for this system. */
export function platformCount(system: StarSystem): number { void system; return 0; }

/** Everything this colony could queue right now (ships, buildings, projects), including disabled entries with reasons. */
export function buildOptions(state: GameState, systemId: Id): BuildOption[] { void state; void systemId; return []; }
/** Add to the end of the colony's queue. Returns false if not allowed. */
export function enqueue(state: GameState, systemId: Id, kind: QueueKind, ref: string): boolean { void state; void systemId; void kind; void ref; return false; }
/** Remove a queue item (invested production is lost). */
export function dequeue(state: GameState, systemId: Id, itemId: Id): boolean { void state; void systemId; void itemId; return false; }
/** Move a queue item up (-1) or down (+1). */
export function moveQueueItem(state: GameState, systemId: Id, itemId: Id, dir: -1 | 1): boolean { void state; void systemId; void itemId; void dir; return false; }
/** Credits needed to finish this item immediately. */
export function rushCost(state: GameState, systemId: Id, itemId: Id): number { void state; void systemId; void itemId; return 0; }
/** Pay credits to complete the item now (it is delivered immediately). */
export function rushItem(state: GameState, systemId: Id, itemId: Id): boolean { void state; void systemId; void itemId; return false; }

/**
 * One player's end-of-turn bookkeeping: add credits, pay upkeep (handle bankruptcy), pour production into
 * each colony's queue (completing ships/buildings/projects with events), feed research.processResearch,
 * repair ships, store player.lastIncome.
 */
export function processEconomy(state: GameState, pid: PlayerId): void { void state; void pid; }
