/**
 * Saving and loading. Owned by the RESEARCH, DIPLOMACY & SAVES agent.
 *
 * A save is just JSON.stringify(GameState). Slots live in localStorage under `spacegame.save.<slot>`
 * with a small index (`spacegame.saves`) of SaveInfo entries. Every storage function fails soft:
 * when storage is missing, blocked or full nothing throws (saveToSlot returns false, loads return null).
 * In tests pass a fake Storage. exportToFile / importFromFile are browser-only.
 */
import { SAVE_VERSION } from './types';
import type { GameState } from './types';

export interface SaveInfo { slot: string; name: string; turn: number; savedAt: number; seed: string }
export const AUTOSAVE_SLOT = 'autosave';
export const SAVE_KEY_PREFIX = 'spacegame.save.';
export const SAVE_INDEX_KEY = 'spacegame.saves';

const INVALID = 'This file is not a valid Space Game save';

export function serialize(state: GameState): string { return JSON.stringify(state); }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Parse + validate (version, required fields). Throws Error with a friendly message on bad input. */
export function deserialize(json: string): GameState {
  let data: unknown;
  try { data = JSON.parse(json); } catch { throw new Error(INVALID); }
  if (!isObj(data)) throw new Error(INVALID);
  if (typeof data.version !== 'number') throw new Error(INVALID);
  if (data.version !== SAVE_VERSION) {
    throw new Error(`This save was made by a different version of Space Game (save version ${data.version}, this game uses version ${SAVE_VERSION}) and cannot be loaded`);
  }
  const s = data;
  const ok = isObj(s.settings) && typeof (s.settings as Record<string, unknown>).seed === 'string'
    && typeof s.rngState === 'number' && typeof s.turn === 'number' && typeof s.nextId === 'number'
    && (s.phase === 'player' || s.phase === 'battles' || s.phase === 'gameover')
    && isObj(s.galaxy) && typeof (s.galaxy as Record<string, unknown>).radius === 'number'
    && isObj(s.tiles) && isObj(s.systems) && isObj(s.fleets) && isObj(s.ships) && isObj(s.diplomacy)
    && Array.isArray(s.players) && s.players.length > 0
    && s.players.every((p) => isObj(p) && isObj(p.research) && Array.isArray((p.research as Record<string, unknown>).researched));
  if (!ok) throw new Error(INVALID);

  // defaults for optional / newer fields
  if (!Array.isArray(s.pendingBattles)) s.pendingBattles = [];
  if (!Array.isArray(s.events)) s.events = [];
  if (!isObj(s.ext)) s.ext = {};
  if (!isObj(s.tutorial)) s.tutorial = { step: 0, done: true };
  if (!isObj(s.winner)) s.winner = null;
  for (const p of s.players as Record<string, unknown>[]) {
    const r = p.research as Record<string, unknown>;
    if (!Array.isArray(r.queue)) r.queue = [];
    if (typeof r.progress !== 'number') r.progress = 0;
    if (r.current === undefined) r.current = null;
    if (!Array.isArray(p.contacts)) p.contacts = [];
    if (!Array.isArray(p.designs)) p.designs = [];
    if (!isObj(p.explored)) p.explored = {};
    if (!isObj(p.visible)) p.visible = {};
    if (!isObj(p.systemIntel)) p.systemIntel = {};
    if (p.ai === undefined) p.ai = null;
    for (const f of ['unlockedHulls', 'unlockedComponents', 'unlockedBuildings', 'unlockedProjects']) {
      if (!Array.isArray(p[f])) p[f] = [];
    }
  }
  return s as unknown as GameState;
}

// ───────────────────────────── localStorage slots ─────────────────────────────

function resolve(storage?: Storage): Storage | null {
  if (storage) return storage;
  try {
    const ls = (globalThis as { localStorage?: Storage }).localStorage;
    return ls && typeof ls.getItem === 'function' ? ls : null;
  } catch { return null; }
}

function readIndex(st: Storage): SaveInfo[] {
  try {
    const raw = st.getItem(SAVE_INDEX_KEY);
    if (!raw) return [];
    const list: unknown = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    return list.filter((x): x is SaveInfo => isObj(x) && typeof x.slot === 'string' && typeof x.turn === 'number')
      .map((x) => ({ slot: x.slot, name: String(x.name ?? x.slot), turn: x.turn, savedAt: Number(x.savedAt) || 0, seed: String(x.seed ?? '') }));
  } catch { return []; }
}

function writeIndex(st: Storage, list: SaveInfo[]): boolean {
  try { st.setItem(SAVE_INDEX_KEY, JSON.stringify(list)); return true; } catch { return false; }
}

/**
 * Save into a named slot (overwrites). Returns true on success, false when storage is unavailable or full.
 * `name` is the label shown in the load menu (defaults to "Autosave" or the slot name).
 */
export function saveToSlot(state: GameState, slot: string, storage?: Storage, name?: string): boolean {
  const st = resolve(storage);
  if (!st) return false;
  try {
    st.setItem(SAVE_KEY_PREFIX + slot, serialize(state));
  } catch { return false; }
  const info: SaveInfo = {
    slot, name: name ?? (slot === AUTOSAVE_SLOT ? 'Autosave' : slot), turn: state.turn, savedAt: Date.now(), seed: state.settings.seed,
  };
  const list = readIndex(st).filter((x) => x.slot !== slot);
  list.push(info);
  // the data is saved even if the index write fails; listSaves just will not show it
  return writeIndex(st, list);
}

/** Load a slot. null when the slot is empty, storage is unavailable, or the data is damaged / from another version. */
export function loadFromSlot(slot: string, storage?: Storage): GameState | null {
  const st = resolve(storage);
  if (!st) return null;
  try {
    const raw = st.getItem(SAVE_KEY_PREFIX + slot);
    return raw ? deserialize(raw) : null;
  } catch { return null; }
}

/** All saves, newest first. Entries whose data has gone missing are skipped. */
export function listSaves(storage?: Storage): SaveInfo[] {
  const st = resolve(storage);
  if (!st) return [];
  try {
    return readIndex(st)
      .filter((x) => st.getItem(SAVE_KEY_PREFIX + x.slot) !== null)
      .sort((a, b) => b.savedAt - a.savedAt);
  } catch { return []; }
}

export function deleteSave(slot: string, storage?: Storage): void {
  const st = resolve(storage);
  if (!st) return;
  try { st.removeItem(SAVE_KEY_PREFIX + slot); } catch { /* ignore */ }
  writeIndex(st, readIndex(st).filter((x) => x.slot !== slot));
}

/** Is there an autosave to continue from? */
export function hasAutosave(storage?: Storage): boolean {
  const st = resolve(storage);
  if (!st) return false;
  try { return st.getItem(SAVE_KEY_PREFIX + AUTOSAVE_SLOT) !== null; } catch { return false; }
}

// ───────────────────────────── files (browser only) ─────────────────────────────

/** File name used by exportToFile, e.g. "space-game-turn-42-ORION-1234.json". */
export function exportFileName(state: GameState): string {
  const seed = String(state.settings.seed).replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'game';
  return `space-game-turn-${state.turn}-${seed}.json`;
}

/** Browser only: download the save as a .json file. Returns false (and does nothing) outside a browser. */
export function exportToFile(state: GameState): boolean {
  if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) return false;
  try {
    const url = URL.createObjectURL(new Blob([serialize(state)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = exportFileName(state);
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch { return false; }
}

/** Browser only: read a save file chosen by the user. Rejects with a friendly Error if it is not a valid save. */
export async function importFromFile(file: File): Promise<GameState> {
  let text: string;
  try { text = await file.text(); } catch { throw new Error('Could not read that file'); }
  return deserialize(text);
}
