/** Builds the hover tooltip for a galaxy hex — only from what the human is allowed to know. */
import { HULLS } from '../../core/data/hulls';
import { ASTEROID_DEFENCE_BONUS, BLACKHOLE_DAMAGE, BLACKHOLE_PULL_RANGE, MOVE_COST } from '../../core/data/rules';
import { fleetPower } from '../../core/designs';
import { getStatus } from '../../core/diplomacy';
import { colonyYields, platformCount, queueItemName, queueItemTurns } from '../../core/economy';
import { distance, key } from '../../core/hex';
import { fleetSpeed, pendingBattleOf } from '../../core/movement';
import { getDesign } from '../../core/state';
import { HUMAN, type DiploStatus, type Fleet, type GameState, type Hex, type Terrain, type Yields } from '../../core/types';
import { COLOR, fmt, h, ICON } from '../dom';
import type { Art } from './art';
import { PLANET_COLOR } from './art';
import type { Derived } from './derived';

const TERRAIN_NAME: Record<Terrain, string> = {
  empty: 'Empty space', system: 'Star system', nebula: 'Nebula', asteroids: 'Asteroid field', blackhole: 'Black hole',
};
const TERRAIN_EFFECT: Record<Terrain, string> = {
  empty: `Open space. Costs ${MOVE_COST.empty} move to enter.`,
  system: `Costs ${MOVE_COST.system} move to enter. An Outpost Ship can claim an unowned system.`,
  nebula: `Costs ${MOVE_COST.nebula} move to enter. Sensors cannot see inside: a fleet here is only spotted from the next hex, and can itself only see 1 hex.`,
  asteroids: `Slow going: costs ${MOVE_COST.asteroids} moves to enter. Defenders in a battle here are harder to hit (−${ASTEROID_DEFENCE_BONUS}% enemy accuracy).`,
  blackhole: `Impassable. At the end of each turn fleets within ${BLACKHOLE_PULL_RANGE} hexes are pulled one hex closer, and ships next to it lose ${Math.round(BLACKHOLE_DAMAGE * 100)}% hull.`,
};
const SIZE_NAME = ['', 'Small', 'Medium', 'Large'];
const STATUS: Record<DiploStatus, { text: string; cls: string }> = {
  war: { text: `${ICON.war} At war`, cls: 'bad' },
  peace: { text: `${ICON.peace} At peace`, cls: 'dim' },
  pact: { text: `${ICON.pact} Non-aggression pact`, cls: 'good' },
};

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

function yieldsEl(y: Yields): HTMLElement {
  const part = (icon: string, color: string, n: number) => h('span', { style: `color:${color};margin-right:8px;white-space:nowrap` }, `${icon} ${fmt(n)}`);
  return h('span', { class: 'mono' },
    part(ICON.credits, COLOR.credits, y.credits), part(ICON.production, COLOR.production, y.production), part(ICON.research, COLOR.research, y.research));
}

function ownerEl(state: GameState, pid: number): HTMLElement {
  const p = state.players[pid];
  return h('span', { style: `color:${p?.color ?? '#fff'};font-weight:600` }, p?.name ?? 'Unknown');
}

function fleetEl(state: GameState, fleet: Fleet): HTMLElement {
  const own = fleet.owner === HUMAN;
  const groups = new Map<string, number>();
  for (const id of fleet.shipIds) {
    const ship = state.ships[id];
    const design = ship && getDesign(state, ship.designId);
    if (!design) continue;
    const label = `${design.name} (${HULLS[design.hullId]?.name ?? design.hullId})`;
    groups.set(label, (groups.get(label) ?? 0) + 1);
  }
  const rows: HTMLElement[] = [];
  for (const [label, n] of groups) rows.push(h('div', null, `${n}× ${label}`));
  const facts: (HTMLElement | string)[] = [h('span', null, `Strength ${fmt(fleetPower(state, fleet))}`)];
  if (own) {
    facts.push(h('span', { class: fleet.movesLeft < 1 ? 'warn' : '' }, `${ICON.speed} Moves ${fmt(fleet.movesLeft)}/${fmt(fleetSpeed(state, fleet))}`));
  } else {
    const st = STATUS[getStatus(state, HUMAN, fleet.owner)];
    facts.push(h('span', { class: st.cls }, st.text));
  }
  const notes: HTMLElement[] = [];
  if (pendingBattleOf(state, fleet.id)) notes.push(h('div', { class: 'bad' }, `${ICON.war} Committed to an attack`));
  else if (own && fleet.path && fleet.path.length > 0) notes.push(h('div', { class: 'faint' }, 'Travelling — continues next turn'));
  return h('div', { class: 'map-tip-fleet' },
    h('div', { class: 'map-tip-row' }, h('span', { class: 'swatch', style: `color:${state.players[fleet.owner]?.color ?? '#fff'}` }),
      h('b', null, fleet.name), h('span', { class: 'dim' }, own ? 'Your fleet' : state.players[fleet.owner]?.name ?? 'Unknown')),
    h('div', { class: 'map-tip-ships' }, rows),
    h('div', { class: 'map-tip-facts' }, facts),
    notes,
  );
}

export function buildTooltip(state: GameState, art: Art, d: Derived, hex: Hex): HTMLElement | null {
  const k = key(hex);
  const tile = state.tiles[k];
  if (!tile) return null;
  const me = state.players[HUMAN];
  if (!me.explored[k]) {
    return h('div', null, h('h4', null, 'Unexplored space'), h('div', { class: 'dim' }, 'Send a ship here to chart it.'));
  }
  const visible = !!me.visible[k];
  const out: (HTMLElement | null)[] = [];
  const sys = tile.systemId ? state.systems[tile.systemId] : undefined;

  if (sys) {
    const owner = d.knownOwner[sys.id] ?? null;
    const intel = me.systemIntel[sys.id];
    const capital = owner !== null && state.players[owner]?.capitalSystemId === sys.id;
    out.push(h('h4', null, `${sys.name}${capital ? ' ★ Capital' : ''}`));
    if (visible) {
      out.push(h('div', null, owner === null ? h('span', { class: 'dim' }, 'Unclaimed') : ['Owner: ', ownerEl(state, owner)]));
      if (owner !== null && owner !== HUMAN) {
        const st = STATUS[getStatus(state, HUMAN, owner)];
        out.push(h('div', { class: st.cls }, st.text));
      }
    } else {
      out.push(h('div', { class: 'dim' }, 'Last seen: ', owner === null ? 'Unclaimed' : ownerEl(state, owner), `, turn ${intel?.turn ?? '?'}`));
    }
    const planets = sys.planets.map((p) => h('div', { class: 'map-tip-row' },
      h('span', { class: 'map-tip-planet', style: `background:${PLANET_COLOR[p.type] ?? '#ccc'}` }),
      h('span', { class: 'grow' }, `${p.name} `, h('span', { class: 'dim' }, `· ${SIZE_NAME[p.size] ?? ''} ${cap(p.type)}`)),
      yieldsEl(p.yields)));
    out.push(h('div', { class: 'map-tip-block' }, planets));
    if (visible && sys.owner === HUMAN && sys.colony) {
      const q = sys.colony.queue[0];
      const turns = q ? queueItemTurns(state, sys.id, q.id) : 0;
      out.push(h('div', { class: 'map-tip-block' },
        h('div', { class: 'map-tip-row' }, h('span', { class: 'dim grow' }, 'Colony output / turn'), yieldsEl(colonyYields(state, sys.id))),
        h('div', { class: 'map-tip-row' }, h('span', { class: 'dim' }, 'Building:'),
          q ? h('span', null, `${queueItemName(state, q.kind, q.ref)} `, h('span', { class: 'dim' }, isFinite(turns) ? `(${turns} turn${turns === 1 ? '' : 's'})` : '(stalled)'))
            : h('span', { class: 'warn' }, 'Nothing — queue is empty'))));
    }
    if (visible && sys.owner !== null) {
      const n = platformCount(sys);
      if (n > 0) out.push(h('div', null, `${ICON.armour} ${n} defence platform${n === 1 ? '' : 's'}`));
    }
    out.push(h('div', { class: 'faint map-tip-effect' }, TERRAIN_EFFECT.system));
  } else {
    out.push(h('h4', null, TERRAIN_NAME[tile.terrain]));
    out.push(h('div', { class: 'dim map-tip-effect' }, TERRAIN_EFFECT[tile.terrain]));
    const owner = d.territory[k];
    if (owner !== undefined) out.push(h('div', { class: 'faint' }, 'Territory of ', ownerEl(state, owner)));
  }

  // a known black hole nearby is worth a warning
  if (tile.terrain !== 'blackhole') {
    for (const t of art.tiles) {
      if (t.bh && me.explored[t.key] && distance(hex, t) <= BLACKHOLE_PULL_RANGE) {
        out.push(h('div', { class: 'warn' }, `${ICON.warning} Inside a black hole's pull — fleets ending their turn here are dragged closer.`));
        break;
      }
    }
  }

  const fleets = d.fleetsAt[k] ?? [];
  if (fleets.length > 0) out.push(h('div', { class: 'map-tip-fleets' }, fleets.slice(0, 5).map((f) => fleetEl(state, f)),
    fleets.length > 5 ? h('div', { class: 'faint' }, `…and ${fleets.length - 5} more fleets`) : null));
  if (!visible) out.push(h('div', { class: 'faint' }, 'Outside sensor range — showing what was last seen.'));
  return h('div', null, out);
}
