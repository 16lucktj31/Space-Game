/** STUB — owned by the GALAXY & MOVEMENT agent. */
import type { GameSettings, GameState } from './types';

/**
 * Build a complete, ready-to-play game: galaxy, players (human = 0, then `aiCount` AI factions from
 * rules.AI_FACTIONS, shuffled by seed), a capital colony each (with a shipyard), two scouts each,
 * starter designs, starting unlocks, peace between everyone, visibility computed, turn = 1, phase 'player'.
 */
export function createGame(settings: GameSettings): GameState {
  void settings;
  throw new Error('not implemented');
}

export const DEFAULT_SETTINGS: GameSettings = {
  seed: 'ORION-1234', galaxySize: 'medium', aiCount: 3, difficulty: 'normal',
  playerName: 'Terran Alliance', playerColor: '#4db8ff', tutorial: true,
};
