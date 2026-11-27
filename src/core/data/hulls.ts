/** Hull classes. IDs are fixed (lead-owned); the combat/balance agent may tune the numbers. */
import type { HullDef, HullId } from '../types';

export const HULLS: Record<HullId, HullDef> = {
  scout: {
    id: 'scout', name: 'Scout', size: 1, hull: 30, armour: 5, shields: 10, speed: 5, tacticalSpeed: 4,
    sensorRange: 3, evasion: 25, weaponSlots: 1, utilitySlots: 1, cost: 30, upkeep: 1, starting: true,
    description: 'Fast, fragile explorer with excellent sensors.',
  },
  frigate: {
    id: 'frigate', name: 'Frigate', size: 2, hull: 60, armour: 20, shields: 20, speed: 4, tacticalSpeed: 4,
    sensorRange: 2, evasion: 15, weaponSlots: 2, utilitySlots: 1, cost: 60, upkeep: 2, starting: true,
    description: 'Cheap, nimble warship. The backbone of early fleets.',
  },
  destroyer: {
    id: 'destroyer', name: 'Destroyer', size: 3, hull: 100, armour: 40, shields: 40, speed: 4, tacticalSpeed: 3,
    sensorRange: 2, evasion: 10, weaponSlots: 3, utilitySlots: 2, cost: 110, upkeep: 3,
    description: 'Versatile escort with room for defensive utilities.',
  },
  cruiser: {
    id: 'cruiser', name: 'Cruiser', size: 4, hull: 170, armour: 70, shields: 70, speed: 3, tacticalSpeed: 3,
    sensorRange: 2, evasion: 5, weaponSlots: 4, utilitySlots: 3, cost: 200, upkeep: 5,
    description: 'Heavy ship of the line with strong all-round stats.',
  },
  carrier: {
    id: 'carrier', name: 'Carrier', size: 5, hull: 220, armour: 60, shields: 80, speed: 3, tacticalSpeed: 2,
    sensorRange: 3, evasion: 0, weaponSlots: 4, utilitySlots: 3, cost: 280, upkeep: 7, allowsFighters: true,
    description: 'Launches fighter wings that savage large ships. The only hull that can carry fighters.',
  },
  dreadnought: {
    id: 'dreadnought', name: 'Dreadnought', size: 6, hull: 360, armour: 140, shields: 140, speed: 2, tacticalSpeed: 2,
    sensorRange: 2, evasion: 0, weaponSlots: 6, utilitySlots: 4, cost: 450, upkeep: 10,
    description: 'A slow, colossal battleship bristling with weapons.',
  },
  outpost: {
    id: 'outpost', name: 'Outpost Ship', size: 2, hull: 40, armour: 0, shields: 0, speed: 3, tacticalSpeed: 2,
    sensorRange: 1, evasion: 0, weaponSlots: 0, utilitySlots: 0, cost: 80, upkeep: 1, starting: true,
    fixedDesign: true, canColonise: true,
    description: 'Unarmed colony ship. Move it to an unclaimed star system to claim it (the ship is used up).',
  },
  platform: {
    id: 'platform', name: 'Defence Platform', size: 4, hull: 150, armour: 60, shields: 60, speed: 0, tacticalSpeed: 0,
    sensorRange: 2, evasion: 0, weaponSlots: 3, utilitySlots: 2, cost: 0, upkeep: 0, fixedDesign: true,
    description: 'Immobile orbital fortress that defends a colony in battle.',
  },
};

/** Hulls the player can pick in the ship designer, smallest first. */
export const DESIGNABLE_HULLS: HullId[] = ['scout', 'frigate', 'destroyer', 'cruiser', 'carrier', 'dreadnought'];
