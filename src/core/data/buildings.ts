/** Colony buildings and megaprojects. IDs are fixed (lead-owned); numbers may be tuned. */
import type { BuildingDef, BuildingId, ProjectDef, ProjectId } from '../types';

const LIST: BuildingDef[] = [
  { id: 'shipyard', name: 'Shipyard', cost: 60, upkeep: 0.5, yields: { production: 1 }, maxPerColony: 1, shipyard: true, starting: true,
    description: 'Lets this colony build ships. Docked ships repair faster.' },
  { id: 'mine', name: 'Asteroid Mine', cost: 50, upkeep: 0.5, yields: { production: 3 }, maxPerColony: 3, starting: true,
    description: '+3 Production.' },
  { id: 'research_lab', name: 'Research Lab', cost: 60, upkeep: 0.5, yields: { research: 3 }, maxPerColony: 3, starting: true,
    description: '+3 Research.' },
  { id: 'trade_hub', name: 'Trade Hub', cost: 60, upkeep: 0, yields: { credits: 10 }, maxPerColony: 2,
    description: '+10 Credits.' },
  { id: 'defence_platform', name: 'Defence Platform', cost: 90, upkeep: 1, maxPerColony: 3, platform: true,
    description: 'An armed orbital fortress that fights alongside your fleets when this colony is attacked.' },
  { id: 'sensor_array', name: 'Sensor Array', cost: 70, upkeep: 0.5, maxPerColony: 1, sensorRange: 3,
    description: '+3 sensor range for this colony.' },
  { id: 'orbital_foundry', name: 'Orbital Foundry', cost: 140, upkeep: 1, yieldPct: { production: 25 }, maxPerColony: 1,
    description: '+25% Production in this colony.' },
  { id: 'research_institute', name: 'Research Institute', cost: 160, upkeep: 1, yieldPct: { research: 25 }, maxPerColony: 1,
    description: '+25% Research in this colony.' },
  { id: 'stock_exchange', name: 'Stellar Exchange', cost: 150, upkeep: 0, yieldPct: { credits: 25 }, maxPerColony: 1,
    description: '+25% Credits in this colony.' },
];

export const BUILDINGS: Record<BuildingId, BuildingDef> = Object.fromEntries(LIST.map((b) => [b.id, b]));
export const BUILDING_LIST: BuildingDef[] = LIST;

export const PROJECTS: Record<ProjectId, ProjectDef> = {
  dyson_sphere: {
    id: 'dyson_sphere', name: 'Dyson Sphere', cost: 1800,
    description: 'Enclose a star to harvest its entire output. Completing it wins a Science victory.',
  },
};
