/** Ship design summaries used by the fleet panel and the colony build list. */
import { COMPONENTS } from '../../core/data/components';
import { HULLS } from '../../core/data/hulls';
import { computeStats, WEAPON_COUNTER_TEXT } from '../../core/designs';
import type { ShipDesign, ShipStats, WeaponType } from '../../core/types';
import { COLOR, h, ICON } from '../dom';
import { cap, tip } from './util';

export const WEAPON_LABEL: Record<WeaponType, string> = { laser: 'Laser', railgun: 'Railgun', missile: 'Missile', fighter: 'Fighters' };
const WEAPON_LETTER: Record<WeaponType, string> = { laser: 'L', railgun: 'R', missile: 'M', fighter: 'F' };

/** Small coloured pips, one per weapon, e.g. [L][L][M]. */
export function weaponPips(stats: ShipStats, withTips = true): HTMLElement {
  const wrap = h('span', { class: 'pips' });
  for (const w of stats.weapons) {
    const pip = h('span', { class: 'pip', style: `color:${COLOR[w.type]};border-color:${COLOR[w.type]}`, text: WEAPON_LETTER[w.type] });
    if (withTips) tip(pip, `${w.name} (${WEAPON_LABEL[w.type]}) — ${COMPONENTS[w.componentId]?.counterHint ?? ''}`);
    wrap.appendChild(pip);
  }
  if (stats.weapons.length === 0) wrap.appendChild(h('span', { class: 'faint', text: 'Unarmed' }));
  return wrap;
}

const stat = (ico: string, label: string, value: string | number, color?: string): HTMLElement =>
  h('div', { class: 'ds-stat' }, h('span', { class: 'ds-ico', style: color ? `color:${color}` : '', text: ico }), h('span', { class: 'dim', text: label }), h('b', { class: 'mono', text: String(value) }));

/** Full description of a design: defences, weapons with what they are good against, utilities. */
export function designCard(design: ShipDesign, stats: ShipStats = computeStats(design)): HTMLElement {
  const hull = HULLS[design.hullId];
  const utils = design.utilities.map((id) => COMPONENTS[id]).filter(Boolean);
  return h('div', { class: 'design-card' },
    h('h4', { text: design.name }),
    h('div', { class: 'dim ds-sub', text: `${hull?.name ?? cap(design.hullId)} class · ${hull?.description ?? ''}` }),
    h('div', { class: 'ds-grid' },
      stat(ICON.hull, 'Hull', stats.hull, COLOR.hull),
      stat(ICON.armour, 'Armour', stats.armour, COLOR.armour),
      stat(ICON.shields, 'Shields', stats.shields, COLOR.shields),
      stat(ICON.speed, 'Speed', stats.speed),
      stat(ICON.sensor, 'Sensors', stats.sensorRange),
      stat(ICON.upkeep, 'Upkeep', `${stats.upkeep}${ICON.credits}`, COLOR.credits)),
    h('div', { class: 'ds-head', text: 'Weapons' }),
    stats.weapons.length === 0 ? h('div', { class: 'faint', text: stats.canColonise ? 'Unarmed. Can claim an unowned star system (the ship is used up).' : 'Unarmed.' }) : null,
    stats.weapons.map((w) => h('div', { class: 'ds-weapon' },
      h('div', {}, h('b', { style: `color:${COLOR[w.type]}`, text: w.name }), h('span', { class: 'dim', text: ` · ${WEAPON_LABEL[w.type]} · ${w.damage} dmg · range ${w.range}${w.cooldown > 1 ? ` · fires every ${w.cooldown} turns` : ''}` })),
      h('div', { class: 'ds-counter' }, h('span', { class: 'good', text: `▲ ${WEAPON_COUNTER_TEXT[w.type].strong}` }), h('span', { class: 'bad', text: `▼ Countered by: ${WEAPON_COUNTER_TEXT[w.type].counteredBy}` })))),
    h('div', { class: 'ds-head', text: 'Defences & utilities' }),
    utils.length === 0 ? h('div', { class: 'faint', text: 'None fitted.' }) : null,
    utils.map((c) => h('div', { class: 'ds-util' }, h('b', { text: c.name }), h('span', { class: 'dim', text: ` — ${c.counterHint ? `${c.counterHint}. ` : ''}${c.description}` }))),
    stats.pointDefence === 0 && stats.weapons.length > 0 ? h('div', { class: 'warn ds-note', text: 'No point defence: exposed to missiles.' }) : null,
    stats.flak === 0 && stats.size >= 4 ? h('div', { class: 'warn ds-note', text: 'Big hull without flak: a prime target for fighters.' }) : null);
}
