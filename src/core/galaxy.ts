/**
 * Random galaxy generation. Owned by the GALAXY & MOVEMENT agent.
 * Fully deterministic: the same settings + the same RNG cursor always give the same galaxy.
 */
import { GALAXY_RADIUS } from './data/rules';
import { distance, hexesInRange, key, line, neighbors, pixelToHex } from './hex';
import { pick, rand, randInt, shuffle, type RngHolder } from './rng';
import type { GameSettings, Hex, HexKey, Id, Planet, PlanetType, StarSystem, Terrain, Tile, Yields } from './types';

export interface GeneratedGalaxy {
  radius: number;
  tiles: Record<HexKey, Tile>;
  systems: Record<Id, StarSystem>;
  /** one per player, index = PlayerId */
  homeSystemIds: Id[];
}

// ───────────────────────────── tuning ─────────────────────────────
/** Fraction of hexes that are star systems. */
const SYSTEM_DENSITY = 0.095;
const NEBULA_DENSITY = 0.09;
const ASTEROID_DENSITY = 0.09;
/** Homes sit on a ring at this fraction of the galaxy radius. */
const HOME_RING = 0.65;
/** No nebula / asteroids / black hole this close to a home. */
const HOME_SAFE_RANGE = 2;
/** Each home gets at least this many unowned systems within HOME_NEIGHBOUR_RANGE. */
const HOME_NEIGHBOURS = 3;
const HOME_NEIGHBOUR_RANGE = 5;
/** Black holes keep this far from systems (so no system sits inside the pull range) and from each other. */
const BLACKHOLE_SYSTEM_GAP = 3;
const BLACKHOLE_HOME_GAP = 4;
const BLACKHOLE_SPACING = 4;
const BLACKHOLES: Record<string, [number, number]> = { small: [2, 2], medium: [3, 4], large: [4, 5] };

const STAR_COLORS = ['#ffd27a', '#ffb35c', '#ff8a6b', '#fff4d6', '#a8d4ff', '#7fb0ff', '#ffe9a8'];

const GREEK = [
  'Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta', 'Eta', 'Theta', 'Iota', 'Kappa', 'Lambda', 'Mu',
  'Nu', 'Xi', 'Omicron', 'Pi', 'Rho', 'Sigma', 'Tau', 'Upsilon', 'Phi', 'Chi', 'Psi', 'Omega',
];
const CONSTELLATIONS = [
  'Andromedae', 'Aquilae', 'Arietis', 'Aurigae', 'Bootis', 'Carinae', 'Cassiopeiae', 'Centauri', 'Cephei', 'Ceti',
  'Corvi', 'Cygni', 'Draconis', 'Eridani', 'Geminorum', 'Herculis', 'Hydrae', 'Leonis', 'Lyrae', 'Orionis',
  'Pavonis', 'Pegasi', 'Persei', 'Phoenicis', 'Sagittarii', 'Scorpii', 'Serpentis', 'Tauri', 'Velorum', 'Virginis',
];
const CATALOGUES = ['Gliese ', 'HD ', 'Wolf ', 'Ross ', 'Kepler-', 'Struve '];
const HOME_NAMES = ['Aldara', 'Corvanis', 'Helion', 'Tyrrhen', 'Vesperine', 'Oryndal', 'Kaelus', 'Miravel', 'Sarpedon', 'Ithaca'];
const ROMAN = ['I', 'II', 'III', 'IV', 'V'];

/** Relative chance of each yield point landing on credits / production / research, per planet type. */
const TYPE_MIX: Record<PlanetType, [number, number, number]> = {
  terran: [3, 3, 4],
  ocean: [3, 2, 4],
  desert: [3, 4, 1],
  ice: [1, 2, 4],
  volcanic: [1, 6, 1],
  barren: [1, 5, 1],
  gas: [6, 1, 2],
};
const PLANET_TYPES: PlanetType[] = ['terran', 'ocean', 'desert', 'desert', 'ice', 'ice', 'volcanic', 'barren', 'barren', 'gas', 'gas'];

/** Every home gets the same planets so starts are fair: totals credits 8 / production 6 / research 4. */
const HOME_PLANETS: { type: PlanetType; size: 1 | 2 | 3; yields: Yields }[] = [
  { type: 'terran', size: 3, yields: { credits: 4, production: 2, research: 2 } },
  { type: 'gas', size: 2, yields: { credits: 3, production: 1, research: 1 } },
  { type: 'barren', size: 2, yields: { credits: 1, production: 3, research: 1 } },
];

const ORIGIN: Hex = { q: 0, r: 0 };

// ───────────────────────────── generator ─────────────────────────────
export function generateGalaxy(settings: GameSettings, rng: RngHolder): GeneratedGalaxy {
  const radius = GALAXY_RADIUS[settings.galaxySize] ?? GALAXY_RADIUS.medium;
  const playerCount = Math.max(1, Math.floor(settings.aiCount) + 1);

  const allHexes = hexesInRange(ORIGIN, radius);
  const tiles: Record<HexKey, Tile> = {};
  for (const h of allHexes) tiles[key(h)] = { q: h.q, r: h.r, terrain: 'empty' };

  const systems: Record<Id, StarSystem> = {};
  const systemList: StarSystem[] = [];
  const usedNames = new Set<string>();
  const blackHoles: Hex[] = [];

  const terrainAt = (h: Hex): Terrain | undefined => tiles[key(h)]?.terrain;
  const minDistTo = (h: Hex, others: Hex[]): number => {
    let best = Infinity;
    for (const o of others) best = Math.min(best, distance(h, o));
    return best;
  };
  const systemGap = (h: Hex): number => minDistTo(h, systemList.map((s) => s.hex));

  const addSystem = (hex: Hex, name: string, planets: Planet[]): StarSystem => {
    const sys: StarSystem = {
      id: `s${systemList.length + 1}`, name, hex: { q: hex.q, r: hex.r },
      starColor: pick(rng, STAR_COLORS), planets, owner: null, colony: null,
    };
    systems[sys.id] = sys;
    systemList.push(sys);
    const tile = tiles[key(hex)];
    tile.terrain = 'system';
    tile.systemId = sys.id;
    return sys;
  };
  const addRandomSystem = (hex: Hex): StarSystem => {
    const name = systemName(rng, usedNames);
    return addSystem(hex, name, randomPlanets(rng, name));
  };

  // 1. Homes, spread around a ring.
  const homeHexes = placeHomes(rng, radius, playerCount);
  const homeNames = shuffle(rng, [...HOME_NAMES]);
  const homeSystemIds: Id[] = homeHexes.map((hex, i) => {
    const name = homeNames[i % homeNames.length] + (i >= homeNames.length ? ` ${i + 1}` : '');
    usedNames.add(name);
    const planets: Planet[] = HOME_PLANETS.map((p, j) => ({
      name: `${name} ${ROMAN[j]}`, type: p.type, size: p.size, yields: { ...p.yields },
    }));
    return addSystem(hex, name, planets).id;
  });

  // 2. Guaranteed claimable neighbours for every home.
  const ensureNeighbours = (): void => {
    for (const home of homeHexes) {
      const count = (): number =>
        systemList.filter((s) => !homeSystemIds.includes(s.id) && distance(s.hex, home) <= HOME_NEIGHBOUR_RANGE).length;
      // prefer well-spaced spots, then accept anything that is merely not adjacent to another system
      for (const gap of [3, 2]) {
        if (count() >= HOME_NEIGHBOURS) break;
        const spots = shuffle(rng, hexesInRange(home, HOME_NEIGHBOUR_RANGE - 1).filter((h) => distance(h, home) >= 2));
        for (const h of spots) {
          if (count() >= HOME_NEIGHBOURS) break;
          if (terrainAt(h) !== 'empty' || systemGap(h) < gap || minDistTo(h, blackHoles) < 2) continue;
          addRandomSystem(h);
        }
      }
    }
  };
  ensureNeighbours();

  // 3. Black holes: away from homes, systems and each other.
  const [bhMin, bhMax] = BLACKHOLES[settings.galaxySize] ?? BLACKHOLES.medium;
  const bhTarget = randInt(rng, bhMin, bhMax);
  for (const h of shuffle(rng, [...allHexes])) {
    if (blackHoles.length >= bhTarget) break;
    if (terrainAt(h) !== 'empty') continue;
    if (minDistTo(h, homeHexes) < BLACKHOLE_HOME_GAP || systemGap(h) < BLACKHOLE_SYSTEM_GAP) continue;
    if (minDistTo(h, blackHoles) < BLACKHOLE_SPACING) continue;
    tiles[key(h)].terrain = 'blackhole';
    blackHoles.push(h);
  }

  // 4. Fill up with ordinary systems (never adjacent to each other).
  const systemTarget = Math.round(allHexes.length * SYSTEM_DENSITY);
  for (const gap of [3, 2]) {
    for (const h of shuffle(rng, [...allHexes])) {
      if (systemList.length >= systemTarget) break;
      if (terrainAt(h) !== 'empty' || systemGap(h) < gap) continue;
      if (minDistTo(h, blackHoles) < BLACKHOLE_SYSTEM_GAP) continue;
      addRandomSystem(h);
    }
  }

  // 5. Nebulas and asteroid fields in organic clumps, keeping home surroundings clear.
  const clumpOk = (h: Hex): boolean => terrainAt(h) === 'empty' && minDistTo(h, homeHexes) > HOME_SAFE_RANGE;
  const growClumps = (terrain: Terrain, target: number): void => {
    let placed = 0;
    for (let attempt = 0; attempt < 600 && placed < target; attempt++) {
      const seed = pick(rng, allHexes);
      if (!clumpOk(seed)) continue;
      const size = Math.min(randInt(rng, 3, 8), target - placed);
      const clump: Hex[] = [seed];
      tiles[key(seed)].terrain = terrain;
      for (let tries = 0; tries < size * 8 && clump.length < size; tries++) {
        const next = pick(rng, neighbors(pick(rng, clump)));
        if (!clumpOk(next)) continue;
        tiles[key(next)].terrain = terrain;
        clump.push(next);
      }
      placed += clump.length;
    }
  };
  growClumps('nebula', Math.round(allHexes.length * NEBULA_DENSITY));
  growClumps('asteroids', Math.round(allHexes.length * ASTEROID_DENSITY));

  // 6. Safety nets: everything must be reachable, and homes must still have their neighbours.
  fixConnectivity(tiles, homeHexes[0], blackHoles);
  ensureNeighbours();

  return { radius, tiles, systems, homeSystemIds };
}

/** Evenly spaced points on a ring with a little seeded jitter; retried if two homes end up too close. */
function placeHomes(rng: RngHolder, radius: number, count: number): Hex[] {
  const minGap = Math.max(4, Math.floor(radius * 0.5));
  let best: Hex[] = [];
  let bestGap = -1;
  for (let attempt = 0; attempt < 24; attempt++) {
    const offset = rand(rng) * Math.PI * 2;
    const homes: Hex[] = [];
    for (let i = 0; i < count; i++) {
      const angle = offset + (i * Math.PI * 2) / count + (rand(rng) - 0.5) * 0.2;
      const ringR = radius * HOME_RING + (rand(rng) - 0.5);
      // neighbouring hex centres are sqrt(3) apart when the hex size is 1
      const px = Math.cos(angle) * ringR * Math.sqrt(3);
      const py = Math.sin(angle) * ringR * Math.sqrt(3);
      let h = pixelToHex(px, py, 1);
      // keep homes a couple of hexes inside the rim
      while (distance(h, ORIGIN) > Math.max(1, radius - 2)) h = line(h, ORIGIN)[1];
      homes.push(h);
    }
    let gap = Infinity;
    for (let a = 0; a < homes.length; a++) {
      for (let b = a + 1; b < homes.length; b++) gap = Math.min(gap, distance(homes[a], homes[b]));
    }
    if (gap > bestGap) { best = homes; bestGap = gap; }
    if (gap >= minGap) break;
  }
  return best;
}

/** Hex keys reachable from `start` without entering a black hole. */
export function floodFill(tiles: Record<HexKey, Tile>, start: Hex): Record<HexKey, 1> {
  const seen: Record<HexKey, 1> = { [key(start)]: 1 };
  const stack: Hex[] = [start];
  while (stack.length) {
    const h = stack.pop() as Hex;
    for (const n of neighbors(h)) {
      const k = key(n);
      const t = tiles[k];
      if (!t || seen[k] || t.terrain === 'blackhole') continue;
      seen[k] = 1;
      stack.push(n);
    }
  }
  return seen;
}

/** Turn black holes back into empty space until every passable hex can be reached. */
function fixConnectivity(tiles: Record<HexKey, Tile>, start: Hex, blackHoles: Hex[]): void {
  for (let guard = 0; guard <= blackHoles.length; guard++) {
    const seen = floodFill(tiles, start);
    const cutOff = Object.values(tiles).find((t) => t.terrain !== 'blackhole' && !seen[key(t)]);
    if (!cutOff) return;
    // remove a black hole that separates the reachable area from the rest
    const culprit = blackHoles.find(
      (b) => tiles[key(b)].terrain === 'blackhole' && neighbors(b).some((n) => seen[key(n)]),
    );
    if (!culprit) return;
    tiles[key(culprit)].terrain = 'empty';
  }
}

function systemName(rng: RngHolder, used: Set<string>): string {
  for (let i = 0; i < 200; i++) {
    const name = rand(rng) < 0.72
      ? `${pick(rng, GREEK)} ${pick(rng, CONSTELLATIONS)}`
      : `${pick(rng, CATALOGUES)}${randInt(rng, 100, 999)}`;
    if (!used.has(name)) { used.add(name); return name; }
  }
  const fallback = `NGC ${1000 + used.size}`;
  used.add(fallback);
  return fallback;
}

/** 1–3 planets whose yields add up to roughly 3–7 points; the planet type decides the mix. */
function randomPlanets(rng: RngHolder, systemName: string): Planet[] {
  const roll = rand(rng);
  const count = roll < 0.35 ? 1 : roll < 0.8 ? 2 : 3;
  const total = randInt(rng, Math.max(3, count + 1), 7);
  // split the points between the planets, at least one each
  const points: number[] = new Array(count).fill(1);
  for (let i = count; i < total; i++) points[randInt(rng, 0, count - 1)] += 1;

  return points.map((pts, i) => {
    const type = pick(rng, PLANET_TYPES);
    const mix = TYPE_MIX[type];
    const yields: Yields = { credits: 0, production: 0, research: 0 };
    for (let p = 0; p < pts; p++) {
      const r = rand(rng) * (mix[0] + mix[1] + mix[2]);
      if (r < mix[0]) yields.credits += 1;
      else if (r < mix[0] + mix[1]) yields.production += 1;
      else yields.research += 1;
    }
    // richer planets tend to be bigger; gas giants are never small
    let size = pts <= 1 ? 1 : pts <= 3 ? 2 : 3;
    if (size < 3 && rand(rng) < 0.25) size += 1;
    if (type === 'gas' && size < 2) size = 2;
    return { name: `${systemName} ${ROMAN[i]}`, type, size: size as 1 | 2 | 3, yields };
  });
}
