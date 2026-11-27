/**
 * STUB — owned by the SHIPS & COMBAT agent. Replace the bodies, keep (and extend) the exported signatures.
 * Ship designs and their resolved stats.
 */
import { COMPONENTS } from './data/components';
import { HULLS } from './data/hulls';
import { getDesign } from './state';
import type { Fleet, GameState, HullId, ComponentId, Player, PlayerId, Ship, ShipDesign, ShipStats } from './types';

/** Resolve a design into final numbers (hull + every fitted component). Pure. */
export function computeStats(design: Pick<ShipDesign, 'hullId' | 'weapons' | 'utilities'>): ShipStats {
  const h = HULLS[design.hullId];
  const s: ShipStats = {
    hullId: h.id, size: h.size, hull: h.hull, armour: h.armour, shields: h.shields, speed: h.speed,
    tacticalSpeed: h.tacticalSpeed, sensorRange: h.sensorRange, evasion: h.evasion, cost: h.cost, upkeep: h.upkeep,
    weapons: [], pointDefence: 0, flak: 0, cloak: false, repair: 0, canColonise: !!h.canColonise, power: 0,
  };
  for (const id of [...design.weapons, ...design.utilities]) {
    const c = COMPONENTS[id];
    if (!c) continue;
    s.cost += c.cost;
    s.upkeep += c.upkeep;
    if (c.weapon) s.weapons.push({ ...c.weapon, componentId: c.id, name: c.name });
    const e = c.effects;
    if (e) {
      s.pointDefence += e.pointDefence ?? 0; s.flak += e.flak ?? 0; s.shields += e.shields ?? 0;
      s.armour += e.armour ?? 0; s.hull += e.hull ?? 0; s.speed += e.speed ?? 0;
      s.tacticalSpeed += e.tacticalSpeed ?? 0; s.evasion += e.evasion ?? 0; s.sensorRange += e.sensorRange ?? 0;
      s.repair += e.repair ?? 0; if (e.cloak) s.cloak = true;
    }
  }
  s.power = Math.round((s.hull + s.armour + s.shields) / 10 + s.weapons.reduce((a, w) => a + (w.damage * w.accuracy) / 100 / w.cooldown, 0));
  return s;
}

/** Stats for an existing ship (looks up its design). */
export function shipStats(state: GameState, ship: Ship): ShipStats {
  const d = getDesign(state, ship.designId);
  if (!d) throw new Error(`Unknown design ${ship.designId}`);
  return computeStats(d);
}

/** Why a design is not legal for this player (empty array = valid). Checks slots, unlocks, carrier-only fighters, maxPerShip, name. */
export function validateDesign(player: Player, design: { name: string; hullId: HullId; weapons: ComponentId[]; utilities: ComponentId[] }): string[] {
  void player; void design;
  return [];
}

/** Validate + add a new design to the player. Returns the design, or throws Error(listing problems). */
export function createDesign(state: GameState, pid: PlayerId, spec: { name: string; hullId: HullId; weapons: ComponentId[]; utilities: ComponentId[] }): ShipDesign {
  void state; void pid; void spec;
  throw new Error('not implemented');
}

/** Mark a design retired (hidden from build menus). Built-in designs cannot be retired. */
export function retireDesign(state: GameState, pid: PlayerId, designId: string): boolean {
  void state; void pid; void designId;
  return false;
}

/**
 * The designs every player starts with. Ids MUST be `p${pid}-scout`, `p${pid}-outpost`, `p${pid}-frigate`
 * (setup, AI and tests rely on them). Also `p${pid}-platform` (hull 'platform', used only in battles).
 */
export function starterDesigns(pid: PlayerId): ShipDesign[] {
  return [
    { id: `p${pid}-scout`, owner: pid, name: 'Pathfinder', hullId: 'scout', weapons: ['laser_1'], utilities: ['sensor_1'], builtIn: true },
    { id: `p${pid}-outpost`, owner: pid, name: 'Outpost Ship', hullId: 'outpost', weapons: [], utilities: [], builtIn: true },
    { id: `p${pid}-frigate`, owner: pid, name: 'Lancer', hullId: 'frigate', weapons: ['laser_1', 'railgun_1'], utilities: ['armour_1'], builtIn: true },
    { id: `p${pid}-platform`, owner: pid, name: 'Defence Platform', hullId: 'platform', weapons: ['laser_1', 'railgun_1', 'laser_1'], utilities: ['armour_1'], builtIn: true },
  ];
}

/** Sum of power of all ships in the fleet, scaled by remaining health. Used by AI and UI strength bars. */
export function fleetPower(state: GameState, fleet: Fleet): number {
  let p = 0;
  for (const id of fleet.shipIds) {
    const ship = state.ships[id];
    if (ship) p += shipStats(state, ship).power;
  }
  return p;
}
