import { describe, expect, it } from 'vitest';
import { aiPropose, declareWar, tickDiplomacy } from '../src/core/diplomacy';
import { rand } from '../src/core/rng';
import { processResearch, queueResearch, setResearch } from '../src/core/research';
import {
  AUTOSAVE_SLOT, SAVE_KEY_PREFIX, deleteSave, deserialize, exportFileName, exportToFile, hasAutosave, importFromFile,
  listSaves, loadFromSlot, saveToSlot, serialize,
} from '../src/core/save';
import { SAVE_VERSION } from '../src/core/types';
import type { GameState } from '../src/core/types';
import { recordProjectBuilt } from '../src/core/victory';
import { addFleet, addSystem, makeState } from './helpers-c';

class FakeStorage implements Storage {
  private data = new Map<string, string>();
  quota = Infinity;
  get length(): number { return this.data.size; }
  clear(): void { this.data.clear(); }
  getItem(k: string): string | null { return this.data.has(k) ? this.data.get(k)! : null; }
  key(i: number): string | null { return [...this.data.keys()][i] ?? null; }
  removeItem(k: string): void { this.data.delete(k); }
  setItem(k: string, v: string): void {
    if (v.length > this.quota) throw new DOMException('quota', 'QuotaExceededError');
    this.data.set(k, v);
  }
}

/** A state with a bit of everything in it. */
function realistic(): GameState {
  const s = makeState(['warlord', 'scientist', 'turtle']);
  for (let i = 0; i < 8; i++) addSystem(s, { q: i - 4, r: i % 3 }, i < 4 ? i : null);
  s.tiles['5,5'] = { q: 5, r: 5, terrain: 'nebula' };
  s.tiles['-5,5'] = { q: -5, r: 5, terrain: 'blackhole' };
  const f = addFleet(s, 0, { q: -4, r: 0 }, 3);
  f.path = [{ q: -3, r: 0 }, { q: -2, r: 0 }];
  addFleet(s, 1, { q: -3, r: 1 }, 2);
  Object.values(s.systems)[0].colony!.queue.push({ id: 'q1', kind: 'ship', ref: 'p0-frigate', progress: 12.5, cost: 82 });
  Object.values(s.systems)[0].colony!.buildings.push('shipyard', 'mine');
  s.players[0].explored['0,0'] = 1;
  s.players[0].systemIntel.sys1 = { owner: 0, turn: 1 };
  setResearch(s, 0, 'rocketry');
  processResearch(s, 0, 12);
  setResearch(s, 0, 'fusion_drive');
  queueResearch(s, 0, 'deep_space_survey');
  processResearch(s, 0, 55);
  s.turn = 9;
  declareWar(s, 1, 0);
  aiPropose(s, 2, 0, 'pact');
  for (let i = 0; i < 3; i++) { s.turn += 1; tickDiplomacy(s); }
  recordProjectBuilt(s, 3, 'dyson_sphere');
  s.pendingBattles.push({ id: 'pb1', attacker: 1, defender: 0, attackerFleetIds: ['x'], fromHex: { q: 0, r: 0 }, hex: { q: 1, r: 0 } });
  rand(s);
  return s;
}

describe('serialize / deserialize', () => {
  it('round-trips a realistic state exactly', () => {
    const s = realistic();
    const json = serialize(s);
    const back = deserialize(json);
    expect(back).toEqual(s);
    expect(back).not.toBe(s);
    expect(serialize(back)).toBe(json);
    // the loaded game continues identically
    expect(rand(back)).toBe(rand(s));
    processResearch(s, 0, 500);
    processResearch(back, 0, 500);
    expect(back.players[0].research).toEqual(s.players[0].research);
  });

  it('rejects things that are not saves with a friendly message', () => {
    const msg = 'This file is not a valid Space Game save';
    for (const bad of ['', 'not json {', 'null', '42', '[]', '{}', '{"version":"1"}', JSON.stringify({ version: SAVE_VERSION, turn: 3 })]) {
      expect(() => deserialize(bad), bad).toThrow(msg);
    }
    const s = realistic() as unknown as Record<string, unknown>;
    for (const field of ['players', 'systems', 'tiles', 'fleets', 'ships', 'settings', 'diplomacy', 'rngState']) {
      const copy = JSON.parse(JSON.stringify(s));
      delete copy[field];
      expect(() => deserialize(JSON.stringify(copy)), field).toThrow(msg);
    }
  });

  it('rejects other versions and says which', () => {
    const s = realistic();
    s.version = SAVE_VERSION + 1;
    expect(() => deserialize(serialize(s))).toThrow(new RegExp(`version ${SAVE_VERSION + 1}.*version ${SAVE_VERSION}`));
  });

  it('fills in defaults for optional fields', () => {
    const raw = JSON.parse(serialize(realistic()));
    delete raw.ext;
    delete raw.events;
    delete raw.pendingBattles;
    delete raw.tutorial;
    delete raw.winner;
    delete raw.players[1].contacts;
    delete raw.players[1].research.queue;
    const back = deserialize(JSON.stringify(raw));
    expect(back.ext).toEqual({});
    expect(back.events).toEqual([]);
    expect(back.pendingBattles).toEqual([]);
    expect(back.winner).toBeNull();
    expect(back.tutorial.done).toBe(true);
    expect(back.players[1].contacts).toEqual([]);
    expect(back.players[1].research.queue).toEqual([]);
    // modules cope with the missing ext
    expect(() => { tickDiplomacy(back); processResearch(back, 0, 5); }).not.toThrow();
  });
});

describe('save slots', () => {
  it('saves, lists, loads and deletes', () => {
    const st = new FakeStorage();
    const s = realistic();
    expect(listSaves(st)).toEqual([]);
    expect(hasAutosave(st)).toBe(false);
    expect(loadFromSlot('slot1', st)).toBeNull();

    expect(saveToSlot(s, 'slot1', st, 'My campaign')).toBe(true);
    expect(st.getItem(SAVE_KEY_PREFIX + 'slot1')).toBe(serialize(s));
    s.turn += 5;
    expect(saveToSlot(s, AUTOSAVE_SLOT, st)).toBe(true);
    expect(hasAutosave(st)).toBe(true);

    const list = listSaves(st);
    expect(list.map((x) => x.slot).sort()).toEqual([AUTOSAVE_SLOT, 'slot1']);
    const one = list.find((x) => x.slot === 'slot1')!;
    expect(one).toMatchObject({ name: 'My campaign', turn: s.turn - 5, seed: 'TEST-1' });
    expect(one.savedAt).toBeGreaterThan(0);
    expect(list.find((x) => x.slot === AUTOSAVE_SLOT)).toMatchObject({ name: 'Autosave', turn: s.turn });
    expect(list[0].savedAt).toBeGreaterThanOrEqual(list[1].savedAt);

    expect(loadFromSlot(AUTOSAVE_SLOT, st)).toEqual(s);
    expect(loadFromSlot('slot1', st)!.turn).toBe(s.turn - 5);

    // overwriting keeps one entry per slot
    saveToSlot(s, 'slot1', st);
    expect(listSaves(st).filter((x) => x.slot === 'slot1')).toHaveLength(1);
    expect(loadFromSlot('slot1', st)!.turn).toBe(s.turn);

    deleteSave('slot1', st);
    expect(listSaves(st).map((x) => x.slot)).toEqual([AUTOSAVE_SLOT]);
    expect(loadFromSlot('slot1', st)).toBeNull();
    deleteSave('never-existed', st);
    deleteSave(AUTOSAVE_SLOT, st);
    expect(listSaves(st)).toEqual([]);
    expect(hasAutosave(st)).toBe(false);
  });

  it('fails soft when storage is full, damaged or missing', () => {
    const st = new FakeStorage();
    const s = realistic();
    st.quota = 100;
    expect(saveToSlot(s, 'big', st)).toBe(false);
    expect(listSaves(st)).toEqual([]);
    st.quota = Infinity;

    st.setItem(SAVE_KEY_PREFIX + 'broken', '{oops');
    st.setItem('spacegame.saves', 'garbage');
    expect(loadFromSlot('broken', st)).toBeNull();
    expect(listSaves(st)).toEqual([]);
    expect(saveToSlot(s, 'ok', st)).toBe(true);
    expect(listSaves(st).map((x) => x.slot)).toEqual(['ok']);

    // index entry whose data vanished is hidden
    st.removeItem(SAVE_KEY_PREFIX + 'ok');
    expect(listSaves(st)).toEqual([]);

    const throwing = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } } as unknown as Storage;
    expect(saveToSlot(s, 'x', throwing)).toBe(false);
    expect(loadFromSlot('x', throwing)).toBeNull();
    expect(listSaves(throwing)).toEqual([]);
    expect(hasAutosave(throwing)).toBe(false);
    expect(() => deleteSave('x', throwing)).not.toThrow();

    // no storage argument and no browser: nothing throws
    expect(() => { saveToSlot(s, 'none'); loadFromSlot('none'); listSaves(); deleteSave('none'); hasAutosave(); }).not.toThrow();
  });
});

describe('files', () => {
  it('names export files after turn and seed', () => {
    const s = realistic();
    s.settings.seed = 'ORION 12/34';
    expect(exportFileName(s)).toBe(`space-game-turn-${s.turn}-ORION-12-34.json`);
  });
  it('exportToFile is a safe no-op outside the browser', () => {
    if (typeof document === 'undefined') expect(exportToFile(realistic())).toBe(false);
  });
  it('imports a chosen file', async () => {
    const s = realistic();
    const file = { text: async () => serialize(s) } as unknown as File;
    expect(await importFromFile(file)).toEqual(s);
    const bad = { text: async () => 'hello' } as unknown as File;
    await expect(importFromFile(bad)).rejects.toThrow('not a valid Space Game save');
  });
});
