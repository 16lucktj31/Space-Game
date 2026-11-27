/** STUB — owned by the RESEARCH, DIPLOMACY & SAVES agent. Works in the browser; in tests pass a fake Storage. */
import type { GameState } from './types';

export interface SaveInfo { slot: string; name: string; turn: number; savedAt: number; seed: string }
export const AUTOSAVE_SLOT = 'autosave';

export function serialize(state: GameState): string { return JSON.stringify(state); }
/** Parse + validate (version, required fields). Throws Error with a friendly message on bad input. */
export function deserialize(json: string): GameState { return JSON.parse(json) as GameState; }
export function saveToSlot(state: GameState, slot: string, storage?: Storage): void { void state; void slot; void storage; }
export function loadFromSlot(slot: string, storage?: Storage): GameState | null { void slot; void storage; return null; }
export function listSaves(storage?: Storage): SaveInfo[] { void storage; return []; }
export function deleteSave(slot: string, storage?: Storage): void { void slot; void storage; }
/** Browser only: download the save as a .json file. */
export function exportToFile(state: GameState): void { void state; }
/** Browser only: read a save file chosen by the user. */
export function importFromFile(file: File): Promise<GameState> { void file; return Promise.reject(new Error('not implemented')); }
