/** New-game setup. Owned by the GALAXY & MOVEMENT agent. */
import { BUILDING_LIST } from './data/buildings';
import { COMPONENT_LIST } from './data/components';
import { HULLS } from './data/hulls';
import { AI_FACTIONS, START_CREDITS } from './data/rules';
import { starterDesigns } from './designs';
import { getRelation } from './diplomacy';
import { foundColony } from './economy';
import { generateGalaxy } from './galaxy';
import { resetMoves, spawnShip } from './movement';
import { hashSeed, shuffle, type RngHolder } from './rng';
import { SAVE_VERSION, type GameSettings, type GameState, type Personality, type Player, type PlayerId } from './types';
import { recomputeVisibility } from './visibility';

/** Scouts every player starts with (each in its own fleet on the home hex). */
const STARTING_SCOUTS = 2;

function makePlayer(id: PlayerId, name: string, color: string, personality: Personality | null): Player {
  const isHuman = personality === null;
  return {
    id, name, color, isHuman, personality, alive: true,
    credits: START_CREDITS,
    capitalSystemId: null,
    research: { researched: [], current: null, progress: 0, queue: [] },
    unlockedHulls: Object.values(HULLS).filter((h) => h.starting).map((h) => h.id),
    unlockedComponents: COMPONENT_LIST.filter((c) => c.starting).map((c) => c.id),
    unlockedBuildings: BUILDING_LIST.filter((b) => b.starting).map((b) => b.id),
    unlockedProjects: [],
    designs: starterDesigns(id),
    explored: {}, visible: {}, systemIntel: {}, contacts: [],
    lastIncome: { credits: 0, production: 0, research: 0, upkeep: 0, net: 0 },
    ai: isHuman ? null : {},
    stats: { shipsBuilt: 0, shipsLost: 0, shipsDestroyed: 0, battlesWon: 0, battlesLost: 0 },
  };
}

/**
 * Build a complete, ready-to-play game: galaxy, players (human = 0, then `aiCount` AI factions from
 * rules.AI_FACTIONS, shuffled by seed), a capital colony each (with a shipyard), two scouts each,
 * starter designs, starting unlocks, peace between everyone, visibility computed, turn = 1, phase 'player'.
 */
export function createGame(settings: GameSettings): GameState {
  // keep our own copy, with the AI count forced into the supported range
  const aiCount = Math.max(1, Math.min(AI_FACTIONS.length, Math.floor(Number(settings.aiCount) || 0)));
  const cfg: GameSettings = { ...settings, aiCount };

  const rng: RngHolder = { rngState: hashSeed(cfg.seed + cfg.galaxySize + cfg.aiCount) };
  const galaxy = generateGalaxy(cfg, rng);
  const factions = shuffle(rng, [...AI_FACTIONS]).slice(0, aiCount);

  const players: Player[] = [makePlayer(0, cfg.playerName, cfg.playerColor, null)];
  factions.forEach((f, i) => players.push(makePlayer(i + 1, f.name, f.color, f.personality)));

  const state: GameState = {
    version: SAVE_VERSION,
    settings: cfg,
    rngState: rng.rngState,
    turn: 1,
    phase: 'player',
    galaxy: { radius: galaxy.radius },
    tiles: galaxy.tiles,
    systems: galaxy.systems,
    players,
    fleets: {},
    ships: {},
    diplomacy: {},
    pendingBattles: [],
    events: [],
    nextId: 0,
    winner: null,
    tutorial: { step: 0, done: !cfg.tutorial },
    ext: {},
  };

  // everyone starts at peace with everyone
  for (let a = 0; a < players.length; a++) {
    for (let b = a + 1; b < players.length; b++) getRelation(state, a, b);
  }

  // capitals and starting ships
  for (const player of players) {
    const home = state.systems[galaxy.homeSystemIds[player.id]];
    foundColony(state, home.id, player.id, true);
    player.capitalSystemId = home.id;
    for (let i = 0; i < STARTING_SCOUTS; i++) spawnShip(state, player.id, `p${player.id}-scout`, home.hex);
  }

  resetMoves(state);
  recomputeVisibility(state);
  return state;
}

export const DEFAULT_SETTINGS: GameSettings = {
  seed: 'ORION-1234', galaxySize: 'medium', aiCount: 3, difficulty: 'normal',
  playerName: 'Terran Alliance', playerColor: '#4db8ff', tutorial: true,
};
