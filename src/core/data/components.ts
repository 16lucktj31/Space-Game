/**
 * Weapons and utility parts. IDs are fixed (lead-owned); the combat/balance agent may tune numbers.
 *
 * COUNTER SYSTEM (see DESIGN.md §5):
 *   laser   — x1.5 vs shields, x0.5 vs armour, medium range
 *   railgun — x1.5 vs armour, x0.5 vs shields, short range
 *   missile — long range, high damage, can be shot down by point defence
 *   fighter — carriers only; bonus vs large hulls, shredded by flak
 */
import type { ComponentDef, ComponentId, Era, UtilityEffects, WeaponType } from '../types';

const HINT: Record<WeaponType, string> = {
  laser: 'Strong vs shields · weak vs armour',
  railgun: 'Strong vs armour · weak vs shields',
  missile: 'Long range · stopped by point defence',
  fighter: 'Strong vs big ships · shredded by flak',
};

function weapon(
  id: string, name: string, era: Era, type: WeaponType,
  damage: number, range: number, accuracy: number, cooldown: number,
  cost: number, description: string, starting = false,
): ComponentDef {
  return {
    id, name, slot: 'weapon', era, cost, upkeep: 0, weapon: { type, damage, range, accuracy, cooldown },
    counterHint: HINT[type], starting, description,
  };
}

function utility(
  id: string, name: string, era: Era, effects: UtilityEffects, cost: number,
  description: string, opts: { starting?: boolean; maxPerShip?: number; counterHint?: string } = {},
): ComponentDef {
  return { id, name, slot: 'utility', era, cost, upkeep: 0, effects, description, ...opts };
}

const LIST: ComponentDef[] = [
  // ── lasers: medium range, accurate ──
  weapon('laser_1', 'Pulse Laser', 'chemical', 'laser', 12, 3, 85, 1, 12, 'Basic beam weapon.', true),
  weapon('laser_2', 'Fusion Beam', 'fusion', 'laser', 18, 3, 85, 1, 22, 'Fusion-pumped beam.'),
  weapon('laser_3', 'Antimatter Lance', 'antimatter', 'laser', 26, 4, 88, 1, 36, 'Focused annihilation beam.'),
  weapon('laser_4', 'Singularity Beam', 'exotic', 'laser', 37, 4, 90, 1, 54, 'Bends space to burn through shields.'),
  // ── railguns: short range, punchy ──
  weapon('railgun_1', 'Mass Driver', 'chemical', 'railgun', 14, 2, 75, 1, 12, 'Hurls metal slugs at close range.', true),
  weapon('railgun_2', 'Coilgun', 'fusion', 'railgun', 22, 2, 78, 1, 20, 'Electromagnetic slug thrower.'),
  weapon('railgun_3', 'Gauss Cannon', 'antimatter', 'railgun', 32, 3, 80, 1, 33, 'Hypervelocity penetrator.'),
  weapon('railgun_4', 'Graviton Driver', 'exotic', 'railgun', 45, 3, 82, 1, 50, 'Fires slugs along a gravity rail.'),
  // ── missiles: long range, slow reload ──
  weapon('missile_1', 'Chemical Missile', 'chemical', 'missile', 23, 5, 80, 2, 16, 'Long-range guided warhead.'),
  weapon('missile_2', 'Fusion Torpedo', 'fusion', 'missile', 36, 6, 80, 2, 28, 'Fusion-tipped torpedo.'),
  weapon('missile_3', 'Antimatter Warhead', 'antimatter', 'missile', 53, 6, 82, 2, 44, 'Devastating antimatter payload.'),
  weapon('missile_4', 'Phase Torpedo', 'exotic', 'missile', 74, 7, 85, 2, 64, 'Slips partly out of phase in flight.'),
  // ── fighters: carriers only ──
  weapon('fighter_1', 'Interceptor Wing', 'fusion', 'fighter', 26, 4, 90, 1, 30, 'A wing of light strike craft.'),
  weapon('fighter_2', 'Bomber Wing', 'antimatter', 'fighter', 38, 5, 90, 1, 46, 'Heavy bombers with anti-capital torpedoes.'),
  weapon('fighter_3', 'Drone Swarm', 'exotic', 'fighter', 53, 5, 92, 1, 66, 'Hundreds of autonomous attack drones.'),

  // ── active defences ──
  utility('pd_1', 'Point Defence Turret', 'chemical', { pointDefence: 1 }, 14, 'Shoots down incoming missiles.', { counterHint: 'Counters missiles' }),
  utility('pd_2', 'Point Defence Grid', 'antimatter', { pointDefence: 2 }, 30, 'Networked anti-missile lasers.', { counterHint: 'Counters missiles' }),
  utility('flak_1', 'Flak Battery', 'fusion', { flak: 1 }, 16, 'Fills space with shrapnel to destroy fighters.', { counterHint: 'Counters fighters' }),
  utility('flak_2', 'Flak Array', 'antimatter', { flak: 2 }, 32, 'Radar-guided flak curtain.', { counterHint: 'Counters fighters' }),
  // ── shields ──
  utility('shield_1', 'Deflector', 'chemical', { shields: 26 }, 14, 'Adds shield strength.', { counterHint: 'Blunts railguns' }),
  utility('shield_2', 'Fusion Shield', 'fusion', { shields: 40 }, 24, 'Adds shield strength.', { counterHint: 'Blunts railguns' }),
  utility('shield_3', 'Antimatter Barrier', 'antimatter', { shields: 65 }, 38, 'Adds shield strength.', { counterHint: 'Blunts railguns' }),
  utility('shield_4', 'Phase Shield', 'exotic', { shields: 100 }, 56, 'Adds shield strength.', { counterHint: 'Blunts railguns' }),
  // ── armour ──
  utility('armour_1', 'Steel Plating', 'chemical', { armour: 26 }, 10, 'Adds armour.', { starting: true, counterHint: 'Blunts lasers' }),
  utility('armour_2', 'Composite Armour', 'fusion', { armour: 40 }, 20, 'Adds armour.', { counterHint: 'Blunts lasers' }),
  utility('armour_3', 'Neutronium Plating', 'antimatter', { armour: 65 }, 34, 'Adds armour.', { counterHint: 'Blunts lasers' }),
  utility('armour_4', 'Exotic Lattice', 'exotic', { armour: 100 }, 50, 'Adds armour.', { counterHint: 'Blunts lasers' }),
  // ── engines (one per ship) ──
  utility('engine_1', 'Ion Thrusters', 'chemical', { speed: 1 }, 12, '+1 map speed.', { maxPerShip: 1 }),
  utility('engine_2', 'Fusion Drive', 'fusion', { speed: 1, tacticalSpeed: 1, evasion: 5 }, 24, '+1 map speed, +1 battle speed, harder to hit.', { maxPerShip: 1 }),
  utility('engine_3', 'Antimatter Drive', 'antimatter', { speed: 2, tacticalSpeed: 1, evasion: 10 }, 40, '+2 map speed, +1 battle speed, much harder to hit.', { maxPerShip: 1 }),
  // ── sensors ──
  utility('sensor_1', 'Long-range Scanner', 'chemical', { sensorRange: 1 }, 10, '+1 sensor range.', { starting: true, maxPerShip: 1 }),
  utility('sensor_2', 'Deep-space Array', 'fusion', { sensorRange: 2 }, 22, '+2 sensor range.', { maxPerShip: 1 }),
  // ── special ──
  utility('repair_1', 'Repair Drones', 'fusion', { repair: 0.06 }, 26, 'Slowly repairs hull and armour anywhere, even mid-battle.', { maxPerShip: 1 }),
  utility('cloak_1', 'Cloaking Device', 'exotic', { cloak: true, evasion: 10 }, 60, 'A fleet where every ship is cloaked is invisible on the galaxy map unless an enemy is adjacent.', { maxPerShip: 1 }),
];

export const COMPONENTS: Record<ComponentId, ComponentDef> = Object.fromEntries(LIST.map((c) => [c.id, c]));
export const COMPONENT_LIST: ComponentDef[] = LIST;
