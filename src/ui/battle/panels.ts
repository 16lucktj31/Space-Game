/** DOM pieces of the battle screen: ship tooltips, the attack preview, the arc diagram and the help overlay. */
import {
  ARC_DAMAGE, ARC_SHIELD_BYPASS, AREA_DEFENCE_RANGE, COVER, ENTER_COST, FIGHTER_BIG_BONUS, FIGHTER_BIG_SIZE, FLAK_REDUCTION,
  LONG_RANGE_PENALTY, MAX_HIT, MIN_HIT, PD_INTERCEPT, previewAttack, RETREAT_HIT_CHANCE, RETREAT_HIT_DAMAGE, shieldsActive, terrainAt,
  type Arc, type AttackPreview, type BattleState, type BattleTerrain, type BattleUnit, type BattleWeapon,
} from '../../core/combat';
import { COUNTER_TABLE, WEAPON_COUNTER_TEXT } from '../../core/designs';
import { COLOR, fmt, h, ICON } from '../dom';
import { ARC_COLOR, arcBonusText, type UnitView } from './scene';
import { facingAngle, hullName, pct, WEAPON_LABEL, WEAPON_PLURAL, WEAPON_TYPES, weaponGroups, type WeaponGroup } from './util';

export const dot = (color: string, hollow = false): HTMLElement =>
  h('span', { class: `bt-dot${hollow ? ' hollow' : ''}`, style: `color:${color}` });

export function statBar(kind: 'shields' | 'armour' | 'hull', cur: number, max: number): HTMLElement {
  const el = h('div', { class: `statbar ${kind}`, title: `${kind[0].toUpperCase()}${kind.slice(1)} ${fmt(Math.round(cur))} / ${fmt(Math.round(max))}` },
    h('span', { style: `width:${max > 0 ? Math.max(0, Math.min(100, (cur / max) * 100)) : 0}%` }));
  if (max <= 0) el.classList.add('none');
  return el;
}

export function weaponState(u: BattleUnit, w: BattleWeapon, index: number, active: boolean): { text: string; cls: string } {
  if (active && u.firedWeapons.includes(index) && w.ready <= 1) return { text: w.cooldown > 1 ? `fired — reloading ${w.ready} turn${w.ready === 1 ? '' : 's'}` : 'fired this turn', cls: 'dim' };
  if (w.ready > 0) return { text: `reloading — ${w.ready} turn${w.ready === 1 ? '' : 's'}`, cls: 'warn' };
  return { text: 'ready', cls: 'good' };
}

const TERRAIN_NAME: Record<BattleTerrain, string> = { open: 'Open space', asteroid: 'Asteroids', nebula: 'Nebula', debris: 'Debris' };
export function terrainText(t: BattleTerrain): string {
  const bits: string[] = [];
  if (COVER[t] > 0) bits.push(`ships here are ${COVER[t]}% harder to hit`);
  if (t === 'nebula') bits.push('shields do not work here');
  if (ENTER_COST[t] > 1) bits.push(`costs ${ENTER_COST[t]} movement to enter`);
  return bits.length ? `${TERRAIN_NAME[t]}: ${bits.join(', ')}.` : `${TERRAIN_NAME[t]}: no effect.`;
}
export const terrainName = (t: BattleTerrain): string => TERRAIN_NAME[t];

/** Everything about one ship, for the hover tooltip. */
export function unitTooltip(battle: BattleState, u: BattleUnit, v: UnitView | undefined, ownerName: string, isMine: boolean): HTMLElement {
  const sh = v ? v.shields : u.shields;
  const ar = v ? v.armour : u.armour;
  const hu = v ? v.hull : u.hull;
  const active = u.side === battle.activeSide;
  const row = (icon: string, color: string, label: string, cur: number, max: number, note?: string) =>
    h('div', { class: 'bt-tt-row' }, h('span', { style: `color:${color}` }, icon), h('span', { class: 'grow' }, label, note ? h('span', { class: 'faint' }, ` ${note}`) : null),
      h('b', { class: 'mono' }, max > 0 ? `${fmt(Math.round(cur))} / ${fmt(Math.round(max))}` : '—'));
  const terrain = terrainAt(battle, u.pos) ?? 'open';
  const weapons = weaponGroups(u).map((g) => {
    const w = g.weapon;
    const st = weaponState(u, w, g.indices[0], active);
    return h('div', { class: 'bt-tt-weapon' },
      h('div', null, dot(COLOR[w.type]), h('b', { style: `color:${COLOR[w.type]}` }, `${g.indices.length > 1 ? `${g.indices.length}× ` : ''}${w.name}`), ' ',
        h('span', { class: st.cls }, `· ${st.text}`)),
      h('div', { class: 'dim' }, `${fmt(w.damage)} damage · range ${w.range} · ${w.accuracy}% accuracy · ${w.cooldown <= 1 ? 'fires every turn' : `fires every ${w.cooldown} turns`}`),
      h('div', { class: 'faint' }, WEAPON_COUNTER_TEXT[w.type].strong));
  });
  return h('div', { class: 'bt-tt' },
    h('h4', null, u.name),
    h('div', { class: 'dim' }, `${hullName(u)} · ${u.designName} · `, h('span', { class: isMine ? 'good' : 'bad' }, isMine ? 'yours' : ownerName)),
    h('div', { class: 'divider' }),
    row(ICON.shields, COLOR.shields, 'Shields', sh, u.maxShields, !shieldsActive(battle, u) && u.maxShields > 0 ? '(offline in nebula)' : undefined),
    row(ICON.armour, COLOR.armour, 'Armour', ar, u.maxArmour),
    row(ICON.hull, COLOR.hull, 'Hull', hu, u.maxHull),
    h('div', { class: 'bt-tt-stats dim' },
      u.isPlatform ? 'Cannot move' : `Speed ${u.tacticalSpeed} hexes`,
      ` · Evasion ${u.evasion}%`,
      u.pointDefence > 0 ? ` · Point defence ${u.pointDefence}` : '',
      u.flak > 0 ? ` · Flak ${u.flak}` : '',
      u.repair > 0 ? ' · Self-repair' : ''),
    u.pointDefence > 0 ? h('div', { class: 'faint' }, 'Point defence shoots down incoming missiles.') : null,
    u.flak > 0 ? h('div', { class: 'faint' }, 'Flak cuts the damage of fighter wings.') : null,
    h('div', { class: 'divider' }),
    weapons.length ? weapons : h('div', { class: 'dim' }, 'Unarmed'),
    terrain !== 'open' ? [h('div', { class: 'divider' }), h('div', { class: 'faint' }, terrainText(terrain))] : null,
  );
}

/** Small picture of the target: its three arcs, and an arrow for where the shot comes from. */
export function arcDiagram(targetFacing: number, attackAngle: number, arc: Arc, size = 74): HTMLElement {
  const c = size / 2;
  const r = size / 2 - 4;
  const f = facingAngle(targetFacing);
  const pt = (a: number, rr: number) => `${(c + Math.cos(a) * rr).toFixed(1)},${(c + Math.sin(a) * rr).toFixed(1)}`;
  const wedge = (a0: number, a1: number, kind: Arc) => {
    const large = a1 - a0 > Math.PI ? 1 : 0;
    const on = kind === arc;
    return `<path d="M${c},${c} L${pt(f + a0, r)} A${r},${r} 0 ${large} 1 ${pt(f + a1, r)} Z" fill="${ARC_COLOR[kind]}" fill-opacity="${on ? 0.6 : 0.14}" stroke="${ARC_COLOR[kind]}" stroke-opacity="${on ? 1 : 0.4}" stroke-width="${on ? 1.6 : 0.8}"/>`;
  };
  const d = Math.PI / 180;
  const ship = `<g transform="translate(${c},${c}) rotate(${(f / d).toFixed(1)})"><path d="M11,0 L-7,-6.5 L-3.5,0 L-7,6.5 Z" fill="#e8f2ff" stroke="#04101e" stroke-width="1"/></g>`;
  const ax = attackAngle;
  const arrow = `<g transform="translate(${c},${c}) rotate(${(ax / d).toFixed(1)})"><path d="M${r + 3},0 L${r - 12},0" stroke="#fff" stroke-width="2.2"/><path d="M${r - 15},0 L${r - 8},-4.5 L${r - 8},4.5 Z" fill="#fff"/></g>`;
  const svg = `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${wedge(-90 * d, 90 * d, 'front')}${wedge(90 * d, 150 * d, 'flank')}${wedge(-150 * d, -90 * d, 'flank')}${wedge(150 * d, 210 * d, 'rear')}${ship}${arrow}</svg>`;
  return h('div', { class: 'bt-arc-diagram', html: svg });
}

export function arcSentence(arc: Arc): string {
  if (arc === 'front') return 'its full shields are in the way';
  return `${arcBonusText(arc)} damage, and ${Math.round(ARC_SHIELD_BYPASS[arc] * 100)}% of it skips the shields`;
}

export interface GroupPreview { group: WeaponGroup; preview: AttackPreview; ready: number[] }

/** Preview of every weapon group of `attacker` against `target` (identical weapons are grouped). */
export function groupPreviews(battle: BattleState, attacker: BattleUnit, target: BattleUnit): GroupPreview[] {
  return weaponGroups(attacker).map((group) => {
    const ready = group.indices.filter((i) => previewAttack(battle, attacker.id, i, target.id).canFire);
    const preview = previewAttack(battle, attacker.id, ready[0] ?? group.indices[0], target.id);
    return { group, preview, ready };
  });
}

function layerBar(b: { shields: number; armour: number; hull: number }, scaleMax: number): HTMLElement {
  const total = b.shields + b.armour + b.hull;
  const seg = (n: number, color: string, label: string) => (n > 0.05
    ? h('span', { style: `flex:${n};background:${color}`, title: `${fmt(Math.round(n))} ${label}` }) : null);
  return h('div', { class: 'bt-layerbar', style: `width:${Math.max(6, Math.min(100, (total / Math.max(1, scaleMax)) * 100))}%` },
    seg(b.shields, COLOR.shields, 'shields'), seg(b.armour, COLOR.armour, 'armour'), seg(b.hull, COLOR.hull, 'hull'));
}

/** The attack preview panel body: what would happen if `attacker` fired at `target` now. */
export function attackPreview(battle: BattleState, attacker: BattleUnit, target: BattleUnit, attackAngle: number, locked: boolean): HTMLElement {
  const groups = groupPreviews(battle, attacker, target);
  const arc = groups[0]?.preview.arc ?? 'front';
  const maxHit = Math.max(1, ...groups.map((g) => g.preview.breakdown.shields + g.preview.breakdown.armour + g.preview.breakdown.hull));
  let expected = 0;
  let anyKill = false;
  const rows = groups.map((gp, i) => {
    const { group, preview: p, ready } = gp;
    const w = group.weapon;
    const n = group.indices.length;
    const can = ready.length > 0;
    expected += p.expectedDamage * ready.length;
    if (can && p.wouldKill) anyKill = true;
    const b = p.breakdown;
    const total = b.shields + b.armour + b.hull;
    const parts: (Node | string)[] = [];
    if (b.shields > 0.5) parts.push(h('span', { style: `color:${COLOR.shields}` }, `${fmt(Math.round(b.shields))} shields`));
    if (b.armour > 0.5) parts.push(h('span', { style: `color:${COLOR.armour}` }, `${fmt(Math.round(b.armour))} armour`));
    if (b.hull > 0.5) parts.push(h('span', { style: `color:${COLOR.hull}` }, `${fmt(Math.round(b.hull))} hull`));
    const joined: (Node | string)[] = [];
    parts.forEach((x, k) => { if (k) joined.push(' · '); joined.push(x); });
    const notes = p.notes.filter((s) => !/^(Flank|Rear|Frontal) attack/.test(s) && !/^Out of range/.test(s));
    return h('div', { class: `bt-pv-weapon${can ? '' : ' off'}` },
      h('div', { class: 'spread' },
        h('span', null, h('span', { class: 'kbd' }, String(i + 1)), ' ', dot(COLOR[w.type]),
          h('b', { style: `color:${COLOR[w.type]}` }, `${n > 1 ? `${n}× ` : ''}${w.name}`)),
        can ? h('span', { class: 'bt-pv-hit', title: `Chance to hit (always between ${MIN_HIT}% and ${MAX_HIT}%)` }, h('b', null, pct(p.hitChance)), ' to hit')
          : h('span', { class: 'warn' }, p.reason ?? 'Cannot fire')),
      p.inRange ? [
        layerBar(b, maxHit),
        h('div', { class: 'bt-pv-line' }, 'A hit removes ', h('b', null, fmt(Math.round(total))), total > 0 ? [' (', joined, ')'] : null, n > 1 ? ' — each' : ''),
        p.interceptChance > 0 ? h('div', { class: 'bt-pv-line', style: `color:${COLOR.missile}` }, `${pct(p.interceptChance * 100)} chance it is shot down first`) : null,
      ] : h('div', { class: 'bt-pv-line dim' }, `Target is ${p.distance} hexes away — this weapon reaches ${w.range}. Move closer.`),
      notes.length ? h('div', { class: 'bt-pv-notes' }, notes.map((s) => h('span', null, s))) : null,
    );
  });
  return h('div', { class: 'bt-pv' },
    h('div', { class: 'bt-pv-head' },
      arcDiagram(target.facing, attackAngle, arc),
      h('div', { class: 'grow' },
        h('div', { class: 'bt-pv-names' }, h('b', null, attacker.name), h('span', { class: 'faint' }, ' fires at '), h('b', null, target.name)),
        h('div', null, 'You hit its ', h('b', { style: `color:${ARC_COLOR[arc]}` }, arc.toUpperCase()), h('span', { class: 'dim' }, ` — ${arcSentence(arc)}.`)),
        arc !== 'rear' ? h('div', { class: 'faint' }, 'Tip: get behind a ship to do more damage.') : null,
      ),
    ),
    rows,
    h('div', { class: 'bt-pv-total spread' },
      h('span', null, 'Average total: ', h('b', null, `${fmt(Math.round(expected))} damage`)),
      anyKill ? h('span', { class: 'badge badge-good' }, 'A hit would destroy it') : null),
    h('div', { class: 'faint bt-pv-foot' }, locked ? 'Choose a weapon below, or fire everything.' : 'Click the enemy to attack.'),
  );
}

// ───────────────────────────── help overlay ─────────────────────────────

export function helpContent(): HTMLElement {
  const mult = (n: number) => h('td', { class: n > 1 ? 'good' : n < 1 ? 'bad' : 'dim' }, `×${n}`);
  const d = Math.PI / 180;
  const table = h('table', { class: 'bt-help-table' },
    h('tr', null, h('th', null, 'Weapon'), h('th', { style: `color:${COLOR.shields}` }, 'vs Shields'), h('th', { style: `color:${COLOR.armour}` }, 'vs Armour'),
      h('th', { style: `color:${COLOR.hull}` }, 'vs Hull'), h('th', null, 'Good at'), h('th', null, 'Stopped by')),
    WEAPON_TYPES.map((t) => h('tr', null,
      h('td', null, dot(COLOR[t]), h('b', { style: `color:${COLOR[t]}` }, WEAPON_PLURAL[t])),
      mult(COUNTER_TABLE[t].shields), mult(COUNTER_TABLE[t].armour), mult(COUNTER_TABLE[t].hull),
      h('td', null, WEAPON_COUNTER_TEXT[t].strong), h('td', { class: 'dim' }, WEAPON_COUNTER_TEXT[t].counteredBy))),
  );
  const key = (k: string, text: string) => h('div', { class: 'bt-help-key' }, h('span', null, k.split(' ').map((x) => h('span', { class: 'kbd' }, x))), h('span', null, text));
  return h('div', { class: 'bt-help' },
    h('div', { class: 'bt-help-cols' },
      h('div', null,
        h('h3', null, 'How a turn works'),
        h('p', null, 'Sides take turns. On your turn every ship may ', h('b', null, 'move once'), ' and ', h('b', null, 'fire each ready weapon once'), ', in any order. Turning on the spot is free.'),
        h('p', null, 'Damage always chews through ', h('b', { style: `color:${COLOR.shields}` }, 'shields'), ' first, then ', h('b', { style: `color:${COLOR.armour}` }, 'armour'), ', then ',
          h('b', { style: `color:${COLOR.hull}` }, 'hull'), '. A ship with no hull left is destroyed.'),
        h('h3', null, 'Facing matters'),
        h('div', { class: 'row', style: 'align-items:flex-start;gap:12px' },
          arcDiagram(0, 135 * d, 'flank', 96),
          h('div', null,
            h('div', null, h('b', { style: `color:${ARC_COLOR.front}` }, 'FRONT'), ' — the shields take the whole hit.'),
            h('div', null, h('b', { style: `color:${ARC_COLOR.flank}` }, 'FLANK'), ` — ${arcSentence('flank')}.`),
            h('div', null, h('b', { style: `color:${ARC_COLOR.rear}` }, 'REAR'), ` — ${arcSentence('rear')}.`),
            h('p', { class: 'dim', style: 'margin-top:6px' }, 'So: point your nose at the enemy, and try to get around behind theirs. The bright half of a shield bubble is the front.'),
          )),
        h('h3', null, 'Hit chance'),
        h('p', null, `Weapon accuracy − target evasion − cover − ${LONG_RANGE_PENALTY} if the target is in the far half of the weapon's range. Always between ${MIN_HIT}% and ${MAX_HIT}%.`),
        h('h3', null, 'Terrain'),
        h('div', null, terrainText('asteroid')),
        h('div', null, terrainText('nebula')),
        h('div', null, terrainText('debris')),
      ),
      h('div', null,
        h('h3', null, 'Which weapon beats what'),
        table,
        h('p', { class: 'dim', style: 'margin-top:8px' },
          `Each point of point defence gives a ${pct(PD_INTERCEPT * 100)} chance to shoot a missile down; each point of flak removes ${pct(FLAK_REDUCTION * 100)} of fighter damage. `,
          `Both also protect friendly ships ${AREA_DEFENCE_RANGE} hex away at half strength. Fighters do ×${FIGHTER_BIG_BONUS} to hulls of cruiser size (${FIGHTER_BIG_SIZE}) and up.`),
        h('h3', null, 'Reading a ship'),
        h('div', { class: 'bt-help-legend' },
          h('div', null, h('span', { class: 'bt-legend-bars' }, h('i', { style: `background:${COLOR.shields}` }), h('i', { style: `background:${COLOR.armour}` }), h('i', { style: `background:${COLOR.hull}` })),
            'Bars above a ship: shields, armour, hull.'),
          h('div', null, h('span', { class: 'bt-legend-pip move' }), 'Arrow pip: lit = can still move this turn.'),
          h('div', null, dot(COLOR.laser), dot(COLOR.laser, true), 'Round pips: one per weapon, in its colour. Lit = ready, hollow = fired or reloading.'),
        ),
        h('h3', null, 'Retreat'),
        h('p', { class: 'dim' }, `Retreating ends the battle. Each withdrawing ship has a ${pct(RETREAT_HIT_CHANCE * 100)} chance of a parting hit for ${pct(RETREAT_HIT_DAMAGE * 100)} of its hull (never fatal). Defenders guarding a colony cannot retreat.`),
        h('h3', null, 'Keys'),
        key('Tab Space', 'next ship that can still act'),
        key('Q E', 'turn the selected ship'),
        key('F Enter', 'fire at the aimed enemy / confirm'),
        key('1 2 3', 'fire just that weapon'),
        key('Enter', 'end turn (when nothing is aimed)'),
        key('A', 'let the computer play this turn'),
        key('Esc', 'cancel'),
        h('div', { class: 'faint', style: 'margin-top:4px' }, 'Mouse wheel zooms, dragging the map pans. Click or press Space during animations to hurry them.'),
      ),
    ),
  );
}

export { WEAPON_LABEL };
