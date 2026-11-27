import { describe, expect, it } from 'vitest';
import { GALAXY_RADIUS, START_CREDITS } from '../src/core/data/rules';
import { floodFill, generateGalaxy } from '../src/core/galaxy';
import { distance, hexesInRange, inRadius, key, neighbors } from '../src/core/hex';
import { hashSeed } from '../src/core/rng';
import { createGame, DEFAULT_SETTINGS } from '../src/core/setup';
import type { GalaxySize, GameSettings } from '../src/core/types';

const settings = (over: Partial<GameSettings> = {}): GameSettings => ({ ...DEFAULT_SETTINGS, tutorial: false, ...over });
const gen = (over: Partial<GameSettings> = {}) => {
  const s = settings(over);
  return generateGalaxy(s, { rngState: hashSeed(s.seed + s.galaxySize + s.aiCount) });
};

const SIZES: GalaxySize[] = ['small', 'medium', 'large'];
const SEEDS = ['ORION-1234', 'VEGA-7', 'x', 'Lyra 99', ''];

describe('generateGalaxy', () => {
  it('is deterministic for the same seed and settings', () => {
    expect(gen()).toEqual(gen());
    expect(JSON.stringify(gen({ seed: 'abc', galaxySize: 'large', aiCount: 4 })))
      .toBe(JSON.stringify(gen({ seed: 'abc', galaxySize: 'large', aiCount: 4 })));
  });

  it('gives different galaxies for different seeds', () => {
    const a = gen({ seed: 'ONE' });
    const b = gen({ seed: 'TWO' });
    expect(JSON.stringify(a.tiles)).not.toBe(JSON.stringify(b.tiles));
  });

  it('advances the rng it is given', () => {
    const rng = { rngState: 42 };
    generateGalaxy(settings(), rng);
    expect(rng.rngState).not.toBe(42);
  });

  for (const size of SIZES) {
    for (const aiCount of [2, 3, 4]) {
      it(`makes a sane ${size} galaxy for ${aiCount} AIs`, () => {
        for (const seed of SEEDS) {
          const g = gen({ seed, galaxySize: size, aiCount });
          const radius = GALAXY_RADIUS[size];
          const tiles = Object.values(g.tiles);
          const systems = Object.values(g.systems);
          const total = 3 * radius * (radius + 1) + 1;
          const homes = g.homeSystemIds.map((id) => g.systems[id]);

          // shape
          expect(g.radius).toBe(radius);
          expect(tiles).toHaveLength(total);
          for (const t of tiles) {
            expect(inRadius(t, radius)).toBe(true);
            expect(g.tiles[key(t)]).toBe(t);
          }

          // terrain counts
          const count = (terrain: string) => tiles.filter((t) => t.terrain === terrain).length;
          expect(count('system')).toBe(systems.length);
          expect(systems.length / total).toBeGreaterThanOrEqual(0.08);
          expect(systems.length / total).toBeLessThanOrEqual(0.115);
          expect(count('nebula') / total).toBeGreaterThan(0.05);
          expect(count('nebula') / total).toBeLessThan(0.12);
          expect(count('asteroids') / total).toBeGreaterThan(0.05);
          expect(count('asteroids') / total).toBeLessThan(0.12);
          expect(count('blackhole')).toBeGreaterThanOrEqual(1);
          expect(count('blackhole')).toBeLessThanOrEqual(5);

          // systems: tiles and records agree, ids and names unique, never adjacent
          expect(new Set(systems.map((s) => s.name)).size).toBe(systems.length);
          for (const s of systems) {
            expect(s.id).toMatch(/^s\d+$/);
            expect(g.systems[s.id]).toBe(s);
            expect(g.tiles[key(s.hex)].terrain).toBe('system');
            expect(g.tiles[key(s.hex)].systemId).toBe(s.id);
            expect(s.owner).toBeNull();
            expect(s.colony).toBeNull();
            expect(s.starColor).toMatch(/^#[0-9a-f]{6}$/);
            for (const n of neighbors(s.hex)) expect(g.tiles[key(n)]?.terrain).not.toBe('system');
          }
          for (const t of tiles) expect(!!t.systemId).toBe(t.terrain === 'system');

          // planets
          for (const s of systems) {
            expect(s.planets.length).toBeGreaterThanOrEqual(1);
            expect(s.planets.length).toBeLessThanOrEqual(3);
            let sum = 0;
            s.planets.forEach((p, i) => {
              expect(p.name).toBe(`${s.name} ${['I', 'II', 'III'][i]}`);
              expect([1, 2, 3]).toContain(p.size);
              for (const v of Object.values(p.yields)) expect(v).toBeGreaterThanOrEqual(0);
              sum += p.yields.credits + p.yields.production + p.yields.research;
            });
            if (!g.homeSystemIds.includes(s.id)) {
              expect(sum).toBeGreaterThanOrEqual(3);
              expect(sum).toBeLessThanOrEqual(7);
            }
          }

          // homes
          expect(homes).toHaveLength(aiCount + 1);
          expect(new Set(g.homeSystemIds).size).toBe(aiCount + 1);
          for (const h of homes) {
            const y = h.planets.reduce(
              (a, p) => ({ credits: a.credits + p.yields.credits, production: a.production + p.yields.production, research: a.research + p.yields.research }),
              { credits: 0, production: 0, research: 0 },
            );
            expect(y).toEqual({ credits: 8, production: 6, research: 4 });
            // nothing nasty close by
            for (const n of hexesInRange(h.hex, 2)) {
              const t = g.tiles[key(n)];
              if (t) expect(['empty', 'system']).toContain(t.terrain);
            }
            // claimable neighbours
            const near = systems.filter((s) => !g.homeSystemIds.includes(s.id) && distance(s.hex, h.hex) <= 5);
            expect(near.length).toBeGreaterThanOrEqual(3);
          }
          // homes far apart
          const minGap = Math.max(4, Math.floor(radius * 0.5));
          for (let a = 0; a < homes.length; a++) {
            for (let b = a + 1; b < homes.length; b++) {
              expect(distance(homes[a].hex, homes[b].hex)).toBeGreaterThanOrEqual(minGap);
            }
          }

          // black holes keep clear of systems
          for (const t of tiles) {
            if (t.terrain !== 'blackhole') continue;
            for (const s of systems) expect(distance(t, s.hex)).toBeGreaterThanOrEqual(2);
            for (const h of homes) expect(distance(t, h.hex)).toBeGreaterThanOrEqual(4);
          }

          // every passable hex (so every system) reachable from every home
          const seen = floodFill(g.tiles, homes[0].hex);
          for (const t of tiles) if (t.terrain !== 'blackhole') expect(seen[key(t)]).toBe(1);
        }
      });
    }
  }
});

describe('createGame', () => {
  it('is deterministic and plain JSON', () => {
    const a = createGame(settings({ seed: 'SAME' }));
    const b = createGame(settings({ seed: 'SAME' }));
    expect(a).toEqual(b);
    expect(JSON.parse(JSON.stringify(a))).toEqual(a);
    expect(createGame(settings({ seed: 'OTHER' })).tiles).not.toEqual(a.tiles);
  });

  it('does not keep a reference to the caller\'s settings', () => {
    const s = settings();
    const g = createGame(s);
    expect(g.settings).toEqual(s);
    expect(g.settings).not.toBe(s);
  });

  for (const aiCount of [2, 3, 4]) {
    it(`sets up a full game with ${aiCount} AIs`, () => {
      const g = createGame(settings({ aiCount, playerName: 'Tester', playerColor: '#123456', tutorial: true }));
      expect(g.turn).toBe(1);
      expect(g.phase).toBe('player');
      expect(g.winner).toBeNull();
      expect(g.pendingBattles).toEqual([]);
      expect(g.tutorial).toEqual({ step: 0, done: false });
      expect(g.players).toHaveLength(aiCount + 1);

      const human = g.players[0];
      expect(human).toMatchObject({ id: 0, name: 'Tester', color: '#123456', isHuman: true, personality: null, ai: null });
      expect(new Set(g.players.map((p) => p.name)).size).toBe(aiCount + 1);

      g.players.forEach((p, i) => {
        expect(p.id).toBe(i);
        expect(p.alive).toBe(true);
        expect(p.credits).toBe(START_CREDITS);
        if (i > 0) {
          expect(p.isHuman).toBe(false);
          expect(p.personality).not.toBeNull();
          expect(p.ai).toEqual({});
        }
        expect(p.unlockedHulls.sort()).toEqual(['frigate', 'outpost', 'scout']);
        expect(p.unlockedComponents).toEqual(expect.arrayContaining(['laser_1', 'railgun_1', 'armour_1', 'sensor_1']));
        expect(p.unlockedComponents).not.toContain('missile_1');
        expect(p.unlockedBuildings).toEqual(expect.arrayContaining(['shipyard', 'mine', 'research_lab']));
        expect(p.unlockedBuildings).not.toContain('trade_hub');
        expect(p.unlockedProjects).toEqual([]);
        expect(p.designs.map((d) => d.id)).toEqual(expect.arrayContaining([`p${i}-scout`, `p${i}-outpost`, `p${i}-frigate`]));
        expect(p.research).toEqual({ researched: [], current: null, progress: 0, queue: [] });

        // capital
        const home = g.systems[p.capitalSystemId as string];
        expect(home.owner).toBe(i);
        expect(home.colony?.isCapital).toBe(true);
        expect(home.colony?.buildings).toContain('shipyard');

        // two scouts in two fleets on the home hex, ready to move
        const fleets = Object.values(g.fleets).filter((f) => f.owner === i);
        expect(fleets).toHaveLength(2);
        expect(new Set(fleets.map((f) => f.name)).size).toBe(2);
        for (const f of fleets) {
          expect(f.hex).toEqual(home.hex);
          expect(f.shipIds).toHaveLength(1);
          expect(g.ships[f.shipIds[0]].designId).toBe(`p${i}-scout`);
          expect(f.movesLeft).toBeGreaterThan(0);
        }

        // sees home, knows it owns it
        expect(p.visible[key(home.hex)]).toBe(1);
        expect(p.explored[key(home.hex)]).toBe(1);
        expect(p.systemIntel[home.id].owner).toBe(i);
        expect(Object.keys(p.visible).length).toBeLessThan(Object.keys(g.tiles).length);
      });

      // exactly one colony each, peace everywhere
      expect(Object.values(g.systems).filter((s) => s.owner !== null)).toHaveLength(aiCount + 1);
      for (let a = 0; a <= aiCount; a++) {
        for (let b = a + 1; b <= aiCount; b++) expect(g.diplomacy[`${a}-${b}`].status).toBe('peace');
      }
    });
  }

  it('uses every AI faction with 4 AIs and honours the tutorial flag', () => {
    const g = createGame(settings({ aiCount: 4, tutorial: false }));
    expect(g.players.slice(1).map((p) => p.personality).sort()).toEqual(['coloniser', 'scientist', 'turtle', 'warlord']);
    expect(g.tutorial.done).toBe(true);
  });

  it('copes with out-of-range AI counts', () => {
    expect(createGame(settings({ aiCount: 9 })).players).toHaveLength(5);
    expect(createGame(settings({ aiCount: 0 })).players).toHaveLength(2);
  });
});
