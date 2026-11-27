/**
 * SHARED TYPES — the single source of truth for every system.
 *
 * Rules:
 *  - GameState must stay plain JSON (no Map/Set/class instances/functions) so it can be saved.
 *  - Core functions MUTATE the GameState passed to them (no immutable copies).
 *  - Nothing in src/core may touch the DOM, window, canvas or audio.
 *  - Only the lead edits this file. Agents: if you need a new shared field, use the
 *    documented extension points (Player.ai, GameState.ext) or keep the type in your own module.
 */

// ───────────────────────────── basics ─────────────────────────────
export type Id = string;
/** Index into GameState.players. The human is always player 0. */
export type PlayerId = number;

export interface Hex { q: number; r: number }
/** `${q},${r}` — see hex.ts key()/parseKey() */
export type HexKey = string;

export interface Yields { credits: number; production: number; research: number }

// ───────────────────────────── galaxy ─────────────────────────────
export type Terrain = 'empty' | 'system' | 'nebula' | 'asteroids' | 'blackhole';

export interface Tile {
  q: number;
  r: number;
  terrain: Terrain;
  /** set when terrain === 'system' */
  systemId?: Id;
}

export type PlanetType = 'terran' | 'ocean' | 'desert' | 'ice' | 'volcanic' | 'barren' | 'gas';

export interface Planet {
  name: string;
  type: PlanetType;
  /** 1 small, 2 medium, 3 large. Sum of sizes drives building slots. */
  size: 1 | 2 | 3;
  /** base yields this planet contributes to its colony every turn */
  yields: Yields;
}

export type QueueKind = 'ship' | 'building' | 'project';

export interface QueueItem {
  id: Id;
  kind: QueueKind;
  /** ship: designId, building: BuildingId, project: ProjectId */
  ref: string;
  /** production points invested so far */
  progress: number;
  /** total production points needed */
  cost: number;
}

/** A colony is a claimed star system. One colony (and one build queue) per system. */
export interface Colony {
  buildings: BuildingId[];
  queue: QueueItem[];
  isCapital: boolean;
  foundedTurn: number;
}

export interface StarSystem {
  id: Id;
  name: string;
  hex: Hex;
  /** css colour of the star, for rendering */
  starColor: string;
  planets: Planet[];
  owner: PlayerId | null;
  /** non-null exactly when owner !== null */
  colony: Colony | null;
}

// ───────────────────────────── ships & designs ─────────────────────────────
export type HullId =
  | 'scout' | 'frigate' | 'destroyer' | 'cruiser' | 'carrier' | 'dreadnought'
  | 'outpost'   // civilian colony ship, claims systems, fixed design
  | 'platform'; // orbital defence platform, only exists inside battles

export interface HullDef {
  id: HullId;
  name: string;
  /** 1 (scout) … 6 (dreadnought). Fighters do bonus damage to size >= 4. */
  size: number;
  hull: number;
  armour: number;
  shields: number;
  /** galaxy-map hexes per turn */
  speed: number;
  /** tactical-battle hexes per turn */
  tacticalSpeed: number;
  sensorRange: number;
  /** percentage points subtracted from attackers' accuracy */
  evasion: number;
  weaponSlots: number;
  utilitySlots: number;
  /** production cost of the bare hull */
  cost: number;
  /** credits per turn */
  upkeep: number;
  /** can mount fighter-type weapons */
  allowsFighters?: boolean;
  /** cannot be used in the ship designer (outpost, platform) */
  fixedDesign?: boolean;
  canColonise?: boolean;
  /** unlocked from turn 1 (otherwise a tech unlocks it) */
  starting?: boolean;
  description: string;
}

export type Era = 'chemical' | 'fusion' | 'antimatter' | 'exotic';
export type Branch = 'weapons' | 'defence' | 'propulsion' | 'economy' | 'special';
export type WeaponType = 'laser' | 'railgun' | 'missile' | 'fighter';
export type ComponentId = string;

export interface WeaponStats {
  type: WeaponType;
  damage: number;
  /** tactical hexes */
  range: number;
  /** base hit chance in percent */
  accuracy: number;
  /** turns between shots (1 = fires every turn) */
  cooldown: number;
}

export interface UtilityEffects {
  /** each point gives a chance to shoot down an incoming missile */
  pointDefence?: number;
  /** each point reduces incoming fighter damage */
  flak?: number;
  shields?: number;
  armour?: number;
  hull?: number;
  speed?: number;
  tacticalSpeed?: number;
  evasion?: number;
  sensorRange?: number;
  /** hides the fleet on the galaxy map if every ship in it has one */
  cloak?: boolean;
  /** fraction of max hull+armour repaired per turn, anywhere (and per battle round) */
  repair?: number;
}

export interface ComponentDef {
  id: ComponentId;
  name: string;
  slot: 'weapon' | 'utility';
  era: Era;
  /** production cost added to the ship */
  cost: number;
  /** credits/turn added to the ship */
  upkeep: number;
  weapon?: WeaponStats;
  effects?: UtilityEffects;
  /** short tag shown in UI, e.g. "Strong vs shields" */
  counterHint?: string;
  /** max copies per ship (e.g. one engine) */
  maxPerShip?: number;
  starting?: boolean;
  description: string;
}

export interface ShipDesign {
  id: Id;
  owner: PlayerId;
  name: string;
  hullId: HullId;
  weapons: ComponentId[];
  utilities: ComponentId[];
  /** hidden from build lists but kept because ships still reference it */
  retired?: boolean;
  /** starter / fixed designs that cannot be deleted */
  builtIn?: boolean;
}

/** Fully resolved numbers for a design. Produced by designs.computeStats(). */
export interface ShipStats {
  hullId: HullId;
  size: number;
  hull: number;
  armour: number;
  shields: number;
  speed: number;
  tacticalSpeed: number;
  sensorRange: number;
  evasion: number;
  cost: number;
  upkeep: number;
  weapons: (WeaponStats & { componentId: ComponentId; name: string })[];
  pointDefence: number;
  flak: number;
  cloak: boolean;
  repair: number;
  canColonise: boolean;
  /** rough combat power rating, used by AI and shown in UI */
  power: number;
}

export interface Ship {
  id: Id;
  owner: PlayerId;
  designId: Id;
  name: string;
  /** current hull points (max comes from the design). Persists between battles. */
  hull: number;
  /** current armour points. Persists between battles. Shields always refill between battles. */
  armour: number;
  fleetId: Id;
  kills: number;
}

export interface Fleet {
  id: Id;
  owner: PlayerId;
  name: string;
  hex: Hex;
  shipIds: Id[];
  /** movement points left this turn */
  movesLeft: number;
  /** remaining hexes of a multi-turn move order (not including current hex), or null */
  path: Hex[] | null;
}

// ───────────────────────────── buildings & projects ─────────────────────────────
export type BuildingId = string;

export interface BuildingDef {
  id: BuildingId;
  name: string;
  cost: number;
  upkeep: number;
  /** flat yields added to the colony */
  yields?: Partial<Yields>;
  /** percentage bonus to colony yields, e.g. { production: 25 } */
  yieldPct?: Partial<Yields>;
  maxPerColony: number;
  /** colony can build ships; ships repair faster here */
  shipyard?: boolean;
  /** each one adds a defence platform to battles at this system */
  platform?: boolean;
  /** extra sensor range for the colony */
  sensorRange?: number;
  starting?: boolean;
  description: string;
}

export type ProjectId = 'dyson_sphere';

export interface ProjectDef {
  id: ProjectId;
  name: string;
  cost: number;
  description: string;
}

// ───────────────────────────── research ─────────────────────────────
export type TechId = string;

export interface TechBonus {
  creditsPct?: number;
  productionPct?: number;
  researchPct?: number;
  /** added to every ship and colony sensor range */
  sensorRange?: number;
  /** added to the fraction repaired per turn at friendly colonies */
  repairRate?: number;
  /** extra building slots per colony */
  buildingSlots?: number;
}

export interface TechDef {
  id: TechId;
  name: string;
  era: Era;
  branch: Branch;
  cost: number;
  prereqs: TechId[];
  unlocks: {
    components?: ComponentId[];
    hulls?: HullId[];
    buildings?: BuildingId[];
    projects?: ProjectId[];
  };
  bonus?: TechBonus;
  description: string;
}

export interface ResearchState {
  researched: TechId[];
  current: TechId | null;
  /** research points invested in `current` */
  progress: number;
  /** techs to research after `current` */
  queue: TechId[];
}

// ───────────────────────────── players ─────────────────────────────
export type Personality = 'warlord' | 'turtle' | 'coloniser' | 'scientist';
export type Difficulty = 'easy' | 'normal' | 'hard';

export interface IncomeReport {
  credits: number;     // gross credits from colonies
  production: number;  // total production across colonies
  research: number;    // total research
  upkeep: number;      // ships + buildings
  net: number;         // credits - upkeep
}

export interface Player {
  id: PlayerId;
  name: string;
  color: string;
  isHuman: boolean;
  /** null for the human */
  personality: Personality | null;
  alive: boolean;
  credits: number;
  capitalSystemId: Id | null;
  research: ResearchState;
  unlockedHulls: HullId[];
  unlockedComponents: ComponentId[];
  unlockedBuildings: BuildingId[];
  unlockedProjects: ProjectId[];
  designs: ShipDesign[];
  /** hexes ever seen */
  explored: Record<HexKey, 1>;
  /** hexes currently inside sensor range (recomputed by visibility.ts) */
  visible: Record<HexKey, 1>;
  /** last known owner of each system this player has seen */
  systemIntel: Record<Id, { owner: PlayerId | null; turn: number }>;
  /** other players this player has met (seen a ship or colony of) */
  contacts: PlayerId[];
  /** income from the most recent turn processing, for the top bar */
  lastIncome: IncomeReport;
  /** free-form memory owned by the AI module (must stay JSON) */
  ai: Record<string, unknown> | null;
  stats: { shipsBuilt: number; shipsLost: number; shipsDestroyed: number; battlesWon: number; battlesLost: number };
}

// ───────────────────────────── diplomacy ─────────────────────────────
export type DiploStatus = 'war' | 'peace' | 'pact';

export interface AttitudeModifier {
  /** human-readable reason, shown in the diplomacy screen */
  reason: string;
  value: number;
  /** amount the value moves toward 0 each turn (0 = permanent) */
  decay: number;
}

export interface Relation {
  status: DiploStatus;
  /** turn the current status began */
  since: number;
  /** modifiers[fromPlayerId] = how `from` feels about the other player in the pair */
  modifiers: Record<number, AttitudeModifier[]>;
}

// ───────────────────────────── battles ─────────────────────────────
/** A battle waiting to be fought. Created by movement when hostile fleets meet. */
export interface PendingBattle {
  id: Id;
  attacker: PlayerId;
  defender: PlayerId;
  /** attacking fleets (they stay on fromHex until the battle is resolved) */
  attackerFleetIds: Id[];
  fromHex: Hex;
  /** the contested hex; all defender fleets (and platforms) there take part */
  hex: Hex;
}

export interface BattleResult {
  pendingId: Id;
  attacker: PlayerId;
  defender: PlayerId;
  /** null = draw (round limit reached) */
  winner: PlayerId | null;
  rounds: number;
  /** true when the losing side withdrew rather than being destroyed */
  retreated: boolean;
  destroyedShipIds: Id[];
  survivors: { shipId: Id; hull: number; armour: number }[];
  /** per-player summary numbers for the end-of-battle screen */
  summary: Record<number, { shipsBefore: number; shipsLost: number; damageDealt: number; platformsLost: number }>;
  systemCaptured: Id | null;
  log: string[];
}

// ───────────────────────────── events / notifications ─────────────────────────────
export type EventType =
  | 'research_done' | 'ship_built' | 'building_built' | 'project_built'
  | 'enemy_spotted' | 'first_contact' | 'system_claimed' | 'system_lost' | 'system_captured'
  | 'battle' | 'diplomacy' | 'economy' | 'blackhole' | 'eliminated' | 'victory' | 'info';

export interface GameEvent {
  id: Id;
  turn: number;
  /** who should see this notification */
  player: PlayerId;
  type: EventType;
  text: string;
  hex?: Hex;
}

// ───────────────────────────── game ─────────────────────────────
export type GalaxySize = 'small' | 'medium' | 'large';
export type VictoryType = 'conquest' | 'science' | 'dominance';

export interface GameSettings {
  /** any text; same seed + same settings = same galaxy */
  seed: string;
  galaxySize: GalaxySize;
  /** 2–4 */
  aiCount: number;
  difficulty: Difficulty;
  playerName: string;
  playerColor: string;
  tutorial: boolean;
}

export interface GameState {
  version: number;
  settings: GameSettings;
  /** seeded RNG cursor — see rng.ts */
  rngState: number;
  turn: number;
  /** 'player' = human may act; 'battles' = pending battles must be resolved before the turn can finish */
  phase: 'player' | 'battles' | 'gameover';
  galaxy: { radius: number };
  tiles: Record<HexKey, Tile>;
  systems: Record<Id, StarSystem>;
  players: Player[];
  fleets: Record<Id, Fleet>;
  ships: Record<Id, Ship>;
  /** key = pairKey(a,b) from diplomacy.ts ("lo-hi") */
  diplomacy: Record<string, Relation>;
  pendingBattles: PendingBattle[];
  events: GameEvent[];
  nextId: number;
  winner: { player: PlayerId; type: VictoryType } | null;
  tutorial: { step: number; done: boolean };
  /** extension point for module-private JSON data, keyed by module name */
  ext: Record<string, unknown>;
}

export const SAVE_VERSION = 1;
export const HUMAN: PlayerId = 0;
