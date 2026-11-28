/**
 * The tech tree. Owned by the RESEARCH, DIPLOMACY & SAVES agent.
 *
 * 4 eras × 5 branches. Rules this data follows (enforced by tests/techtree.test.ts):
 *  - every non-starting component / designable hull / building is unlocked by exactly one tech
 *  - a component's tech is in the component's own era
 *  - prerequisites are never from a later era, and every non-chemical tech has an ancestor in the previous era
 *  - 'dyson_theory' is the capstone and unlocks the Dyson Sphere project
 *
 * Stacked empire bonuses by the end: +65% credits, +65% production, +65% research,
 * +2 sensor range, +2 building slots, +10% repair per turn.
 */
import type { Branch, Era, TechDef, TechId } from '../types';

export const ERAS: { id: Era; name: string }[] = [
  { id: 'chemical', name: 'Chemical Era' },
  { id: 'fusion', name: 'Fusion Era' },
  { id: 'antimatter', name: 'Antimatter Era' },
  { id: 'exotic', name: 'Exotic Era' },
];

export const BRANCHES: { id: Branch; name: string }[] = [
  { id: 'weapons', name: 'Weapons' },
  { id: 'defence', name: 'Defence' },
  { id: 'propulsion', name: 'Propulsion' },
  { id: 'economy', name: 'Economy' },
  { id: 'special', name: 'Special' },
];

/** The capstone tech that unlocks the Dyson Sphere. */
export const FINAL_TECH: TechId = 'dyson_theory';

const ERA_COST_SCALE: Record<Era, number> = { chemical: 1, fusion: 0.75, antimatter: 0.6, exotic: 0.5 };

function tech(
  id: TechId, name: string, era: Era, branch: Branch, cost: number, prereqs: TechId[],
  unlocks: TechDef['unlocks'], description: string, bonus?: TechDef['bonus'],
): TechDef {
  // Pacing pass (from playtests): later eras were out of reach before games ended, so their costs are scaled down.
  cost = Math.max(10, Math.round((cost * ERA_COST_SCALE[era]) / 5) * 5);
  const t: TechDef = { id, name, era, branch, cost, prereqs, unlocks, description };
  if (bonus) t.bonus = bonus;
  return t;
}

const LIST: TechDef[] = [
  // ═════════════════════════ CHEMICAL ERA (30–70) ═════════════════════════
  tech('rocketry', 'Guided Rocketry', 'chemical', 'weapons', 35, [],
    { components: ['missile_1'] }, 'Unlocks the Chemical Missile: a long-range warhead.'),
  tech('warship_doctrine', 'Warship Doctrine', 'chemical', 'weapons', 70, ['rocketry'],
    { hulls: ['destroyer'] }, 'Unlocks the Destroyer hull: 3 weapon and 2 utility slots.'),

  tech('deflector_fields', 'Deflector Fields', 'chemical', 'defence', 40, [],
    { components: ['shield_1'] }, 'Unlocks the Deflector shield generator.'),
  tech('point_defence', 'Point Defence', 'chemical', 'defence', 50, ['rocketry'],
    { components: ['pd_1'] }, 'Unlocks the Point Defence Turret, which shoots down missiles.'),
  tech('orbital_defence', 'Orbital Fortification', 'chemical', 'defence', 55, [],
    { buildings: ['defence_platform'] }, 'Unlocks the Defence Platform building to protect colonies.'),

  tech('ion_propulsion', 'Ion Propulsion', 'chemical', 'propulsion', 40, [],
    { components: ['engine_1'] }, 'Unlocks Ion Thrusters: +1 map speed for a ship.'),

  tech('interstellar_commerce', 'Interstellar Commerce', 'chemical', 'economy', 35, [],
    { buildings: ['trade_hub'] }, 'Unlocks the Trade Hub building. +10% Credits.', { creditsPct: 10 }),
  tech('industrial_automation', 'Industrial Automation', 'chemical', 'economy', 50, [],
    {}, '+10% Production in every colony.', { productionPct: 10 }),
  tech('scientific_method', 'Unified Science Council', 'chemical', 'economy', 45, [],
    {}, '+10% Research.', { researchPct: 10 }),

  tech('deep_space_survey', 'Deep-space Survey', 'chemical', 'special', 45, [],
    { buildings: ['sensor_array'] }, 'Unlocks the Sensor Array building: +3 sensor range for a colony.'),

  // ═════════════════════════ FUSION ERA (120–260) ═════════════════════════
  tech('fusion_beams', 'Fusion Beams', 'fusion', 'weapons', 140, ['warship_doctrine'],
    { components: ['laser_2'] }, 'Unlocks the Fusion Beam laser.'),
  tech('coilguns', 'Coilguns', 'fusion', 'weapons', 140, ['warship_doctrine'],
    { components: ['railgun_2'] }, 'Unlocks the Coilgun railgun.'),
  tech('fusion_torpedoes', 'Fusion Torpedoes', 'fusion', 'weapons', 150, ['rocketry'],
    { components: ['missile_2'] }, 'Unlocks the Fusion Torpedo missile.'),
  tech('carrier_operations', 'Carrier Operations', 'fusion', 'weapons', 240, ['fusion_torpedoes', 'heavy_hulls'],
    { hulls: ['carrier'], components: ['fighter_1'] }, 'Unlocks the Carrier hull and the Interceptor Wing fighters it launches.'),

  tech('fusion_shields', 'Fusion Shields', 'fusion', 'defence', 140, ['deflector_fields'],
    { components: ['shield_2'] }, 'Unlocks the Fusion Shield generator.'),
  tech('composite_armour', 'Composite Armour', 'fusion', 'defence', 130, ['orbital_defence'],
    { components: ['armour_2'] }, 'Unlocks Composite Armour plating.'),
  tech('flak_batteries', 'Flak Batteries', 'fusion', 'defence', 160, ['point_defence'],
    { components: ['flak_1'] }, 'Unlocks the Flak Battery, which shreds fighters.'),

  tech('fusion_drive', 'Fusion Drive', 'fusion', 'propulsion', 150, ['ion_propulsion'],
    { components: ['engine_2'] }, 'Unlocks the Fusion Drive: faster on the map and in battle.'),
  tech('heavy_hulls', 'Heavy Hull Framing', 'fusion', 'propulsion', 220, ['fusion_drive', 'warship_doctrine'],
    { hulls: ['cruiser'] }, 'Unlocks the Cruiser hull: 4 weapon and 3 utility slots.'),

  tech('fusion_power', 'Fusion Power', 'fusion', 'economy', 130, ['industrial_automation'],
    {}, '+10% Production in every colony.', { productionPct: 10 }),
  tech('orbital_construction', 'Orbital Construction', 'fusion', 'economy', 190, ['fusion_power'],
    { buildings: ['orbital_foundry'] }, 'Unlocks the Orbital Foundry building. +1 building slot in every colony.', { buildingSlots: 1 }),
  tech('galactic_markets', 'Galactic Markets', 'fusion', 'economy', 150, ['interstellar_commerce'],
    {}, '+15% Credits.', { creditsPct: 15 }),
  tech('research_networks', 'Research Networks', 'fusion', 'economy', 170, ['scientific_method'],
    {}, '+15% Research.', { researchPct: 15 }),

  tech('deep_space_arrays', 'Deep-space Arrays', 'fusion', 'special', 150, ['deep_space_survey'],
    { components: ['sensor_2'] }, 'Unlocks the Deep-space Array scanner. +1 sensor range for every ship and colony.', { sensorRange: 1 }),
  tech('repair_drones', 'Repair Drones', 'fusion', 'special', 180, ['deep_space_survey', 'industrial_automation'],
    { components: ['repair_1'] }, 'Unlocks Repair Drones. Ships at your colonies repair 5% more per turn.', { repairRate: 0.05 }),

  // ═════════════════════════ ANTIMATTER ERA (350–650) ═════════════════════════
  tech('antimatter_lances', 'Antimatter Lances', 'antimatter', 'weapons', 400, ['fusion_beams'],
    { components: ['laser_3'] }, 'Unlocks the Antimatter Lance laser.'),
  tech('gauss_cannons', 'Gauss Cannons', 'antimatter', 'weapons', 400, ['coilguns'],
    { components: ['railgun_3'] }, 'Unlocks the Gauss Cannon railgun.'),
  tech('antimatter_warheads', 'Antimatter Warheads', 'antimatter', 'weapons', 420, ['fusion_torpedoes'],
    { components: ['missile_3'] }, 'Unlocks the Antimatter Warhead missile.'),
  tech('bomber_wings', 'Bomber Wings', 'antimatter', 'weapons', 450, ['carrier_operations'],
    { components: ['fighter_2'] }, 'Unlocks Bomber Wing fighters for carriers.'),

  tech('antimatter_barriers', 'Antimatter Barriers', 'antimatter', 'defence', 400, ['fusion_shields'],
    { components: ['shield_3'] }, 'Unlocks the Antimatter Barrier shield generator.'),
  tech('neutronium_plating', 'Neutronium Forging', 'antimatter', 'defence', 380, ['composite_armour'],
    { components: ['armour_3'] }, 'Unlocks Neutronium Plating armour.'),
  tech('defence_grids', 'Networked Defence Grids', 'antimatter', 'defence', 450, ['flak_batteries'],
    { components: ['pd_2', 'flak_2'] }, 'Unlocks the Point Defence Grid and the Flak Array.'),

  tech('antimatter_drive', 'Antimatter Drive', 'antimatter', 'propulsion', 420, ['fusion_drive'],
    { components: ['engine_3'] }, 'Unlocks the Antimatter Drive: +2 map speed and much harder to hit.'),
  tech('capital_shipyards', 'Capital Shipyards', 'antimatter', 'propulsion', 600, ['heavy_hulls', 'antimatter_drive'],
    { hulls: ['dreadnought'] }, 'Unlocks the Dreadnought hull: 6 weapon and 4 utility slots.'),

  tech('antimatter_reactors', 'Antimatter Reactors', 'antimatter', 'economy', 380, ['fusion_power'],
    {}, '+15% Production and +1 building slot in every colony.', { productionPct: 15, buildingSlots: 1 }),
  tech('research_institutes', 'Research Institutes', 'antimatter', 'economy', 450, ['research_networks'],
    { buildings: ['research_institute'] }, 'Unlocks the Research Institute building. +15% Research.', { researchPct: 15 }),
  tech('stellar_finance', 'Stellar Finance', 'antimatter', 'economy', 420, ['galactic_markets'],
    { buildings: ['stock_exchange'] }, 'Unlocks the Stellar Exchange building. +15% Credits.', { creditsPct: 15 }),

  tech('quantum_sensors', 'Quantum Sensors', 'antimatter', 'special', 400, ['deep_space_arrays'],
    {}, '+1 sensor range for every ship and colony.', { sensorRange: 1 }),

  // ═════════════════════════ EXOTIC ERA (800–1400, capstone 2000) ═════════════════════════
  tech('spacetime_weapons', 'Spacetime Weaponry', 'exotic', 'weapons', 1000, ['antimatter_lances', 'gauss_cannons'],
    { components: ['laser_4', 'railgun_4'] }, 'Unlocks the Singularity Beam laser and the Graviton Driver railgun.'),
  tech('phase_torpedoes', 'Phase Torpedoes', 'exotic', 'weapons', 950, ['antimatter_warheads'],
    { components: ['missile_4'] }, 'Unlocks the Phase Torpedo missile.'),
  tech('drone_swarms', 'Autonomous Swarms', 'exotic', 'weapons', 1000, ['bomber_wings'],
    { components: ['fighter_3'] }, 'Unlocks Drone Swarm fighters for carriers.'),

  tech('phase_shields', 'Phase Shielding', 'exotic', 'defence', 950, ['antimatter_barriers'],
    { components: ['shield_4'] }, 'Unlocks the Phase Shield generator.'),
  tech('exotic_lattice', 'Exotic Matter Lattices', 'exotic', 'defence', 900, ['neutronium_plating'],
    { components: ['armour_4'] }, 'Unlocks Exotic Lattice armour.'),

  tech('gravity_manipulation', 'Gravity Manipulation', 'exotic', 'propulsion', 850, ['antimatter_drive'],
    {}, 'Gravity tugs speed up construction and docking: +10% Production, ships at your colonies repair 5% more per turn.',
    { productionPct: 10, repairRate: 0.05 }),

  tech('matter_synthesis', 'Matter Synthesis', 'exotic', 'economy', 900, ['antimatter_reactors'],
    {}, '+20% Production in every colony.', { productionPct: 20 }),
  tech('quantum_economics', 'Quantum Economics', 'exotic', 'economy', 850, ['stellar_finance'],
    {}, '+25% Credits.', { creditsPct: 25 }),
  tech('hyperdimensional_physics', 'Hyperdimensional Physics', 'exotic', 'economy', 950, ['research_institutes'],
    {}, '+25% Research.', { researchPct: 25 }),

  tech('cloaking', 'Cloaking Fields', 'exotic', 'special', 1000, ['quantum_sensors'],
    { components: ['cloak_1'] }, 'Unlocks the Cloaking Device: fully cloaked fleets are hidden on the galaxy map.'),
  tech('dyson_theory', 'Dyson Theory', 'exotic', 'special', 2000,
    ['exotic_lattice', 'gravity_manipulation', 'matter_synthesis', 'hyperdimensional_physics'],
    { projects: ['dyson_sphere'] }, 'Unlocks the Dyson Sphere megaproject. Build it to win a Science victory.'),
];

export const TECH_LIST: TechDef[] = LIST;
export const TECHS: Record<TechId, TechDef> = Object.fromEntries(LIST.map((t) => [t.id, t]));

// ───────────────────────────── layout helper for the research screen ─────────────────────────────

const ERA_INDEX: Record<Era, number> = { chemical: 0, fusion: 1, antimatter: 2, exotic: 3 };
const BRANCH_INDEX: Record<Branch, number> = { weapons: 0, defence: 1, propulsion: 2, economy: 3, special: 4 };

/** Longest chain of same-era prerequisites below this tech (0 = first column of its era). */
function eraDepth(id: TechId, memo: Record<TechId, number>): number {
  if (memo[id] !== undefined) return memo[id];
  const t = TECHS[id];
  let d = 0;
  for (const p of t.prereqs) {
    const pt = TECHS[p];
    if (pt && pt.era === t.era) d = Math.max(d, eraDepth(p, memo) + 1);
  }
  memo[id] = d;
  return d;
}

interface Layout {
  cells: Record<TechId, { col: number; row: number }>;
  eras: Record<Era, { start: number; count: number }>;
  branches: Record<Branch, { start: number; count: number }>;
}
let cached: Layout | null = null;

function buildLayout(): Layout {
  const depth: Record<TechId, number> = {};
  const eraCols = [1, 1, 1, 1];
  for (const t of LIST) eraCols[ERA_INDEX[t.era]] = Math.max(eraCols[ERA_INDEX[t.era]], eraDepth(t.id, depth) + 1);
  const eraStart = [0, 0, 0, 0];
  for (let i = 1; i < 4; i++) eraStart[i] = eraStart[i - 1] + eraCols[i - 1];

  const col: Record<TechId, number> = {};
  for (const t of LIST) col[t.id] = eraStart[ERA_INDEX[t.era]] + depth[t.id];

  // Row offset inside the branch's block: try to sit on the same row as a same-branch prerequisite.
  const offset: Record<TechId, number> = {};
  const used: Record<string, true> = {};
  const height = [1, 1, 1, 1, 1];
  const ordered = [...LIST].sort((a, b) => col[a.id] - col[b.id]);
  for (const t of ordered) {
    const b = BRANCH_INDEX[t.branch];
    const parent = t.prereqs.find((p) => TECHS[p]?.branch === t.branch && offset[p] !== undefined);
    let o = parent !== undefined ? offset[parent] : 0;
    if (used[`${b}:${col[t.id]}:${o}`]) {
      o = 0;
      while (used[`${b}:${col[t.id]}:${o}`]) o += 1;
    }
    used[`${b}:${col[t.id]}:${o}`] = true;
    offset[t.id] = o;
    height[b] = Math.max(height[b], o + 1);
  }
  const branchStart = [0, 0, 0, 0, 0];
  for (let i = 1; i < 5; i++) branchStart[i] = branchStart[i - 1] + height[i - 1];

  const cells: Layout['cells'] = {};
  for (const t of LIST) cells[t.id] = { col: col[t.id], row: branchStart[BRANCH_INDEX[t.branch]] + offset[t.id] };
  const eras = {} as Layout['eras'];
  for (const e of ERAS) eras[e.id] = { start: eraStart[ERA_INDEX[e.id]], count: eraCols[ERA_INDEX[e.id]] };
  const branches = {} as Layout['branches'];
  for (const b of BRANCHES) branches[b.id] = { start: branchStart[BRANCH_INDEX[b.id]], count: height[BRANCH_INDEX[b.id]] };
  return { cells, eras, branches };
}

const layout = (): Layout => (cached ??= buildLayout());

/**
 * Grid position of every tech for the research screen. Columns advance with era, then with depth inside
 * the era (a prerequisite is always in a lower column); rows are grouped by branch. No two techs share a cell.
 */
export function techLayout(): Record<TechId, { col: number; row: number }> {
  const out: Record<TechId, { col: number; row: number }> = {};
  const cells = layout().cells;
  for (const id in cells) out[id] = { ...cells[id] };
  return out;
}

/** Which grid columns each era spans (for column headers): first column and how many. */
export function eraColumns(): Record<Era, { start: number; count: number }> {
  return JSON.parse(JSON.stringify(layout().eras));
}

/** Which grid rows each branch spans (for row headers): first row and how many. */
export function branchRows(): Record<Branch, { start: number; count: number }> {
  return JSON.parse(JSON.stringify(layout().branches));
}
