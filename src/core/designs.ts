/**
 * Ship designs and their resolved stats. Owned by the SHIPS & COMBAT agent.
 *
 * A design is a hull plus a list of weapon and utility component ids. `computeStats` turns it into
 * final numbers; the tactical combat engine (src/core/combat) builds its battle units from those.
 *
 * This file also holds the COUNTER TABLE — the single source of truth for the weapon-type
 * multipliers against each defensive layer. The combat engine reads it, and the UI can render it.
 */
import { COMPONENTS, COMPONENT_LIST } from './data/components';
import { DESIGNABLE_HULLS, HULLS } from './data/hulls';
import { getDesign, newId } from './state';
import type {
  ComponentDef, ComponentId, Era, Fleet, GameState, HullId, Player, PlayerId, Ship, ShipDesign, ShipStats, WeaponType,
} from './types';

// ───────────────────────────── counter system ─────────────────────────────

export type DamageLayer = 'shields' | 'armour' | 'hull';

/**
 * Damage multiplier of each weapon type against each defensive layer (DESIGN.md §5).
 * Damage always goes shields → armour → hull.
 */
export const COUNTER_TABLE: Record<WeaponType, Record<DamageLayer, number>> = {
  laser: { shields: 1.5, armour: 0.5, hull: 1 },
  railgun: { shields: 0.5, armour: 1.5, hull: 1 },
  missile: { shields: 1, armour: 1, hull: 1 },
  fighter: { shields: 1, armour: 1, hull: 1 },
};

export const weaponMultiplier = (type: WeaponType, layer: DamageLayer): number => COUNTER_TABLE[type][layer];

/** One-line teaching text per weapon type, for tooltips and the designer. */
export const WEAPON_COUNTER_TEXT: Record<WeaponType, { strong: string; weak: string; counteredBy: string }> = {
  laser: { strong: 'Strips shields (×1.5)', weak: 'Weak against armour (×0.5)', counteredBy: 'Armour plating' },
  railgun: { strong: 'Cracks armour (×1.5)', weak: 'Weak against shields (×0.5)', counteredBy: 'Shields, keeping your distance' },
  missile: { strong: 'Long range, heavy warhead', weak: 'Slow reload', counteredBy: 'Point defence shoots missiles down' },
  fighter: { strong: 'Bonus damage to big ships (size 4+)', weak: 'Penalty against small ships (size 1–2)', counteredBy: 'Flak removes a large share of fighter damage' },
};

const ERA_RANK: Record<Era, number> = { chemical: 0, fusion: 1, antimatter: 2, exotic: 3 };

// ───────────────────────────── stats ─────────────────────────────

/** Average damage per turn of the listed weapons if every shot were aimed at an undefended target. */
function sustainedDamage(weapons: ShipStats['weapons']): number {
  let dps = 0;
  for (const w of weapons) {
    // a little credit for reach: a longer-ranged weapon gets more shots in over a battle
    dps += ((w.damage * w.accuracy) / 100 / Math.max(1, w.cooldown)) * (1 + 0.04 * (w.range - 3));
  }
  return dps;
}

/**
 * Combat power rating. power ≈ sqrt(effective health × sustained damage): by Lanchester's square law
 * the fighting strength of a force grows with the square root of (staying power × firepower), and
 * this form adds up sensibly across the ships of a fleet.
 *  - effective health = hull + armour + shields, raised by evasion (shots that miss), point defence
 *    and flak (shots that never arrive);
 *  - unarmed ships get a token rating from their health only, so they always count as "low".
 */
export function powerRating(s: Pick<ShipStats, 'hull' | 'armour' | 'shields' | 'evasion' | 'pointDefence' | 'flak' | 'repair' | 'weapons'>): number {
  let ehp = s.hull + s.armour + s.shields;
  ehp /= 1 - Math.min(60, Math.max(0, s.evasion)) / 100;
  ehp *= 1 + 0.06 * Math.min(4, s.pointDefence) + 0.06 * Math.min(4, s.flak) + 2 * s.repair;
  const dps = sustainedDamage(s.weapons);
  if (dps <= 0) return Math.max(1, Math.round(Math.sqrt(ehp) / 3));
  return Math.max(1, Math.round(Math.sqrt(ehp * dps)));
}

/** Resolve a design into final numbers (hull + every fitted component). Pure. */
export function computeStats(design: Pick<ShipDesign, 'hullId' | 'weapons' | 'utilities'>): ShipStats {
  const h = HULLS[design.hullId];
  if (!h) throw new Error(`Unknown hull ${design.hullId}`);
  const s: ShipStats = {
    hullId: h.id, size: h.size, hull: h.hull, armour: h.armour, shields: h.shields, speed: h.speed,
    tacticalSpeed: h.tacticalSpeed, sensorRange: h.sensorRange, evasion: h.evasion, cost: h.cost, upkeep: h.upkeep,
    weapons: [], pointDefence: 0, flak: 0, cloak: false, repair: 0, canColonise: !!h.canColonise, power: 0,
  };
  for (const id of [...design.weapons, ...design.utilities]) {
    const c = COMPONENTS[id];
    if (!c) continue; // empty / unknown slot
    s.cost += c.cost;
    s.upkeep += c.upkeep;
    if (c.weapon) s.weapons.push({ ...c.weapon, componentId: c.id, name: c.name });
    const e = c.effects;
    if (e) {
      s.pointDefence += e.pointDefence ?? 0;
      s.flak += e.flak ?? 0;
      s.shields += e.shields ?? 0;
      s.armour += e.armour ?? 0;
      s.hull += e.hull ?? 0;
      s.speed += e.speed ?? 0;
      s.tacticalSpeed += e.tacticalSpeed ?? 0;
      s.evasion += e.evasion ?? 0;
      s.sensorRange += e.sensorRange ?? 0;
      s.repair += e.repair ?? 0;
      if (e.cloak) s.cloak = true;
    }
  }
  // immobile hulls (platforms) stay immobile whatever is fitted
  if (h.speed === 0) s.speed = 0;
  if (h.tacticalSpeed === 0) s.tacticalSpeed = 0;
  s.power = powerRating(s);
  return s;
}

/** Stats for an existing ship (looks up its design). */
export function shipStats(state: GameState, ship: Ship): ShipStats {
  const d = getDesign(state, ship.designId);
  if (!d) throw new Error(`Unknown design ${ship.designId}`);
  return computeStats(d);
}

/** Short UI strings describing what a design is good and bad against, e.g. for the designer side panel. */
export function describeCounters(stats: ShipStats): string[] {
  const out: string[] = [];
  const types = new Set(stats.weapons.map((w) => w.type));
  for (const t of ['laser', 'railgun', 'missile', 'fighter'] as WeaponType[]) {
    if (types.has(t)) out.push(`${t[0].toUpperCase()}${t.slice(1)}s: ${WEAPON_COUNTER_TEXT[t].strong.toLowerCase()}; countered by ${WEAPON_COUNTER_TEXT[t].counteredBy.toLowerCase()}`);
  }
  if (stats.weapons.length === 0) out.push('Unarmed');
  if (stats.shields > stats.armour * 1.5) out.push('Shield-heavy: resists railguns, vulnerable to lasers');
  else if (stats.armour > stats.shields * 1.5) out.push('Armour-heavy: resists lasers, vulnerable to railguns');
  if (stats.pointDefence > 0) out.push(`Point defence ${stats.pointDefence}: shoots down incoming missiles`);
  else out.push('No point defence: exposed to missiles');
  if (stats.flak > 0) out.push(`Flak ${stats.flak}: shreds fighter wings`);
  else if (stats.size >= 4) out.push('Big hull without flak: a prime target for fighters');
  return out;
}

// ───────────────────────────── validation / management ─────────────────────────────

export const MAX_DESIGN_NAME = 24;

/**
 * Why a design is not legal for this player (empty array = valid).
 * Checks: hull designable & unlocked, components exist / unlocked / in the right kind of slot, slot counts,
 * carrier-only fighters, maxPerShip, non-empty unique name of at most 24 characters.
 * Empty strings in the slot arrays mean "empty slot" and are allowed.
 */
export function validateDesign(
  player: Player,
  design: { name: string; hullId: HullId; weapons: ComponentId[]; utilities: ComponentId[] },
): string[] {
  const problems: string[] = [];
  const name = (design.name ?? '').trim();
  if (!name) problems.push('The design needs a name.');
  else if (name.length > MAX_DESIGN_NAME) problems.push(`The name is too long (max ${MAX_DESIGN_NAME} characters).`);
  else if (player.designs.some((d) => !d.retired && d.name.trim().toLowerCase() === name.toLowerCase())) {
    problems.push(`You already have a design called "${name}".`);
  }

  const hull = HULLS[design.hullId];
  if (!hull || hull.fixedDesign || !DESIGNABLE_HULLS.includes(design.hullId)) {
    problems.push('This hull cannot be used in the ship designer.');
    return problems;
  }
  if (!player.unlockedHulls.includes(design.hullId)) problems.push(`${hull.name} hull has not been researched yet.`);

  const weapons = design.weapons.filter((id) => !!id);
  const utilities = design.utilities.filter((id) => !!id);
  if (weapons.length > hull.weaponSlots) problems.push(`Too many weapons: ${hull.name} has ${hull.weaponSlots} weapon slot${hull.weaponSlots === 1 ? '' : 's'}.`);
  if (utilities.length > hull.utilitySlots) problems.push(`Too many utilities: ${hull.name} has ${hull.utilitySlots} utility slot${hull.utilitySlots === 1 ? '' : 's'}.`);

  const counts: Record<string, number> = {};
  const seen = new Set<string>();
  const check = (id: ComponentId, slot: 'weapon' | 'utility'): void => {
    const c: ComponentDef | undefined = COMPONENTS[id];
    counts[id] = (counts[id] ?? 0) + 1;
    if (seen.has(`${slot}:${id}`)) return;
    seen.add(`${slot}:${id}`);
    if (!c) { problems.push(`Unknown component "${id}".`); return; }
    if (c.slot !== slot) problems.push(`${c.name} does not fit in a ${slot} slot.`);
    if (!player.unlockedComponents.includes(id)) problems.push(`${c.name} has not been researched yet.`);
    if (c.weapon?.type === 'fighter' && !hull.allowsFighters) problems.push(`${c.name}: only carriers can launch fighters.`);
  };
  weapons.forEach((id) => check(id, 'weapon'));
  utilities.forEach((id) => check(id, 'utility'));
  for (const id of Object.keys(counts)) {
    const c = COMPONENTS[id];
    if (c?.maxPerShip !== undefined && counts[id] > c.maxPerShip) {
      problems.push(`Only ${c.maxPerShip} ${c.name} per ship.`);
    }
  }
  return problems;
}

/** Validate + add a new design to the player. Returns the design, or throws Error(listing problems). */
export function createDesign(
  state: GameState, pid: PlayerId,
  spec: { name: string; hullId: HullId; weapons: ComponentId[]; utilities: ComponentId[] },
): ShipDesign {
  const player = state.players[pid];
  if (!player) throw new Error(`Unknown player ${pid}`);
  const problems = validateDesign(player, spec);
  if (problems.length) throw new Error(problems.join(' '));
  const design: ShipDesign = {
    id: newId(state, 'd'),
    owner: pid,
    name: spec.name.trim(),
    hullId: spec.hullId,
    weapons: spec.weapons.filter((id) => !!id),
    utilities: spec.utilities.filter((id) => !!id),
  };
  player.designs.push(design);
  return design;
}

/** Mark a design retired (hidden from build menus). Built-in designs cannot be retired. */
export function retireDesign(state: GameState, pid: PlayerId, designId: string): boolean {
  const d = state.players[pid]?.designs.find((x) => x.id === designId);
  if (!d || d.builtIn || d.retired) return false;
  d.retired = true;
  return true;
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

/** Highest-era unlocked component matching the predicate (ties: later in the data list), or null. */
export function bestUnlocked(player: Pick<Player, 'unlockedComponents'>, match: (c: ComponentDef) => boolean): ComponentDef | null {
  let best: ComponentDef | null = null;
  for (const c of COMPONENT_LIST) {
    if (!match(c) || !player.unlockedComponents.includes(c.id)) continue;
    if (!best || ERA_RANK[c.era] >= ERA_RANK[best.era]) best = c;
  }
  return best;
}

/**
 * The player's `p{pid}-platform` design, refreshed in place with the best parts that player has
 * unlocked: best laser + best railgun + best missile (a second laser until missiles are known),
 * and point defence / shield / armour in the utility slots. Platforms therefore improve with
 * research without the player having to redesign them. Used by combat.createBattle.
 */
export function platformDesign(player: Player): ShipDesign {
  const id = `p${player.id}-platform`;
  let design = player.designs.find((d) => d.id === id);
  if (!design) {
    design = starterDesigns(player.id).find((d) => d.id === id)!;
    player.designs.push(design);
  }
  const hull = HULLS.platform;
  const ofType = (t: WeaponType) => bestUnlocked(player, (c) => c.weapon?.type === t);
  const laser = ofType('laser') ?? COMPONENTS.laser_1;
  const railgun = ofType('railgun') ?? COMPONENTS.railgun_1;
  const missile = ofType('missile');
  design.weapons = [laser.id, railgun.id, (missile ?? laser).id].slice(0, hull.weaponSlots);

  const pd = bestUnlocked(player, (c) => !!c.effects?.pointDefence);
  const shield = bestUnlocked(player, (c) => c.slot === 'utility' && !!c.effects?.shields);
  const armour = bestUnlocked(player, (c) => c.slot === 'utility' && !!c.effects?.armour) ?? COMPONENTS.armour_1;
  const utils: ComponentId[] = [armour.id];
  if (shield) utils.push(shield.id);
  if (pd) utils.push(pd.id);
  // any slots still free get more plating
  while (utils.length < hull.utilitySlots) utils.push(armour.id);
  design.utilities = utils.slice(0, hull.utilitySlots);
  return design;
}

/** Sum of power of all ships in the fleet, scaled by remaining health. Used by AI and UI strength bars. */
export function fleetPower(state: GameState, fleet: Fleet): number {
  let p = 0;
  for (const id of fleet.shipIds) {
    const ship = state.ships[id];
    if (!ship) continue;
    const d = getDesign(state, ship.designId);
    if (!d) continue;
    const s = computeStats(d);
    // shields always refill between battles, so they count as full
    const max = s.hull + s.armour + s.shields;
    const cur = Math.max(0, Math.min(s.hull, ship.hull)) + Math.max(0, Math.min(s.armour, ship.armour)) + s.shields;
    p += s.power * (max > 0 ? cur / max : 1);
  }
  return Math.round(p);
}
