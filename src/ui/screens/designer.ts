/** SHIP DESIGNER screen. */
import { COMPONENTS, COMPONENT_LIST } from '../../core/data/components';
import { DESIGNABLE_HULLS, HULLS } from '../../core/data/hulls';
import { TECH_LIST } from '../../core/data/techs';
import * as designs from '../../core/designs';
import {
  HUMAN, type ComponentDef, type ComponentId, type HullDef, type HullId, type Id, type Player, type ShipDesign,
  type ShipStats, type WeaponType,
} from '../../core/types';
import type { Screen, UI } from '../app';
import { COLOR, ICON, fmt, h, setChildren } from '../dom';
import './designer.css';
import {
  UTILITY_GROUPS, WEAPON_LABEL, WEAPON_PLURAL, WEAPON_TYPES, componentColor, componentIcon, confirmDialog, cooldownText,
  effectLines, hideTip, icon, screenHeader, tip, utilityGroup, type Modal,
} from './shared';

const { computeStats, validateDesign, createDesign, retireDesign, COUNTER_TABLE, weaponMultiplier } = designs;
const MAX_NAME = designs.MAX_DESIGN_NAME ?? 24;

type SlotKind = 'weapon' | 'utility';
interface Draft {
  hullId: HullId;
  weapons: ComponentId[];   // one entry per slot, '' = empty
  utilities: ComponentId[];
  name: string;
  nameEdited: boolean;
  baseId: Id | null;
}

// ───────────────────────────── ship silhouettes (viewBox 0 0 200 80, bow to the right) ─────────────────────────────
const SILHOUETTE: Record<string, { body: string; detail: string }> = {
  scout: {
    body: 'M34 40 54 31 112 35 170 40 112 45 54 49Z M62 31 84 17 100 34Z M62 49 84 63 100 46Z',
    detail: 'M60 40H140',
  },
  frigate: {
    body: 'M24 40 36 27 98 27 132 32 178 40 132 48 98 53 36 53Z M30 19H62V26H30Z M30 54H62V61H30Z',
    detail: 'M44 40H150 M98 27V53',
  },
  destroyer: {
    body: 'M16 40 28 25 70 23 84 14 120 14 132 26 160 32 186 40 160 48 132 54 120 66 84 66 70 57 28 55Z',
    detail: 'M34 40H166 M84 14V66 M120 14V66',
  },
  cruiser: {
    body: 'M10 40 18 23 58 19 72 8 130 8 144 20 170 27 193 40 170 53 144 60 130 72 72 72 58 61 18 57Z',
    detail: 'M26 40H176 M72 8V72 M130 8V72 M100 20V60',
  },
  carrier: {
    body: 'M8 22 46 20 60 10 150 10 176 24 195 40 176 56 150 70 60 70 46 60 8 58Z',
    detail: 'M24 33H172 M24 47H172 M60 10V70 M150 10V70',
  },
  dreadnought: {
    body: 'M4 40 10 19 40 13 56 4 142 4 158 14 182 22 198 40 182 58 158 66 142 76 56 76 40 67 10 61Z',
    detail: 'M18 40H186 M56 4V76 M100 4V76 M142 4V76 M40 26H170 M40 54H170',
  },
  outpost: { body: 'M30 40 46 24 120 24 150 32 168 40 150 48 120 56 46 56Z', detail: 'M60 24V56 M90 24V56 M120 24V56' },
  platform: { body: 'M60 40 80 12 120 12 140 40 120 68 80 68Z M24 36H60V44H24Z M140 36H176V44H140Z', detail: 'M80 40H120 M100 20V60' },
};

function silhouette(hullId: string, cls = ''): HTMLElement {
  const s = SILHOUETTE[hullId] ?? SILHOUETTE.frigate;
  return h('span', {
    class: `sd-sil ${cls}`,
    html: `<svg viewBox="0 0 200 80" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
      <path class="sil-body" d="${s.body}"/><path class="sil-detail" d="${s.detail}"/></svg>`,
  });
}

// ───────────────────────────── wording ─────────────────────────────
const STAT_HELP: Record<string, string> = {
  hull: 'The ship itself. When hull reaches 0 the ship is destroyed. Damage stays until repaired at a colony.',
  armour: 'Takes damage after shields are gone. Halves laser damage, but railguns tear through it. Stays damaged until repaired.',
  shields: 'Take damage first and refill after every battle. Halve railgun damage, but lasers strip them quickly.',
  speed: 'How many hexes the ship moves on the galaxy map each turn. A fleet moves at the speed of its slowest ship.',
  tacticalSpeed: 'How many hexes the ship moves each round inside a battle.',
  sensorRange: 'How far the ship sees on the galaxy map, in hexes.',
  evasion: 'Subtracted from the hit chance of anything shooting at this ship.',
  pointDefence: 'Each point gives a chance to shoot down an incoming missile.',
  flak: 'Each point removes a large share of the damage from enemy fighters.',
  cost: 'Production points a colony needs to build one.',
  upkeep: 'Credits paid every turn for each ship of this design.',
  power: 'A rough overall combat rating — handy for comparing designs.',
};

function techFor(componentId?: ComponentId, hullId?: HullId): string | null {
  for (const t of TECH_LIST) {
    if (componentId && t.unlocks.components?.includes(componentId)) return t.name;
    if (hullId && t.unlocks.hulls?.includes(hullId)) return t.name;
  }
  return null;
}

/** Plain-English verdict on a design. */
export function strengthsAndWeaknesses(s: ShipStats): { good: string[]; bad: string[] } {
  const good: string[] = []; const bad: string[] = [];
  const types = new Set<WeaponType>(s.weapons.map((w) => w.type));
  if (s.weapons.length === 0) {
    bad.push('Unarmed — it cannot fight back');
  } else {
    if (types.has('laser')) good.push('Strong against shielded ships (lasers)');
    if (types.has('railgun')) good.push('Strong against armoured ships (railguns)');
    if (types.has('missile')) good.push('Hits from long range (missiles)');
    if (types.has('fighter')) good.push('Deadly to big ships (fighters)');
    if (types.size === 1) {
      if (types.has('laser')) bad.push('Lasers only — struggles against heavy armour');
      if (types.has('railgun')) bad.push('Railguns only — struggles against shields');
      if (types.has('missile')) bad.push('Missiles only — point defence can shut it down');
      if (types.has('fighter')) bad.push('Fighters only — flak can shut it down');
    }
    const maxRange = Math.max(...s.weapons.map((w) => w.range));
    if (maxRange <= 2) bad.push('Short ranged: needs to close in');
    else if (types.has('missile') && s.weapons.some((w) => w.type !== 'missile' && w.range <= 2)) {
      bad.push('Mixed ranges: the short-range guns only fire up close');
    }
    if (s.weapons.every((w) => w.cooldown > 1)) bad.push('Slow to reload — fires every other turn');
  }
  if (s.pointDefence > 0) good.push(`Point defence ${s.pointDefence} — shoots down missiles`);
  else bad.push('No point defence — vulnerable to missiles');
  if (s.flak > 0) good.push(`Flak ${s.flak} — shreds fighters`);
  else bad.push(s.size >= 4 ? 'No flak — a big target for fighters' : 'No flak — vulnerable to fighters');
  if (s.shields > s.armour * 1.5 && s.shields >= 30) { good.push('Shield-heavy — shrugs off railguns'); bad.push('Relies on shields — lasers strip them quickly'); }
  else if (s.armour > s.shields * 1.5 && s.armour >= 30) { good.push('Armour-heavy — shrugs off lasers'); bad.push('Relies on armour — railguns tear through it'); }
  if (s.evasion >= 20) good.push('Nimble — hard to hit');
  if (s.speed >= 5) good.push('Fast on the galaxy map');
  else if (s.speed <= 2) bad.push('Slow on the galaxy map');
  if (s.repair > 0) good.push('Repairs itself anywhere');
  if (s.cloak) good.push('Cloaked on the galaxy map');
  return { good, bad };
}

export function createDesignerScreen(ui: UI): Screen {
  let root: HTMLElement | null = null;
  let draft!: Draft;
  let selected: { kind: SlotKind; index: number } | null = null;
  let tab: SlotKind = 'weapon';
  let modal: Modal | null = null;
  let savedNote: string | null = null;

  let elDesigns!: HTMLElement; let elHulls!: HTMLElement; let elSlots!: HTMLElement; let elPalette!: HTMLElement;
  let elStats!: HTMLElement; let elProblems!: HTMLElement; let elName!: HTMLInputElement; let elSave!: HTMLButtonElement;
  let elNameCount!: HTMLElement;

  const me = (): Player => ui.game.players[HUMAN];
  const hull = (): HullDef => HULLS[draft.hullId];
  const slots = (kind: SlotKind): ComponentId[] => (kind === 'weapon' ? draft.weapons : draft.utilities);
  const spec = () => ({ name: draft.name, hullId: draft.hullId, weapons: draft.weapons, utilities: draft.utilities });
  const pad = (list: ComponentId[], n: number): ComponentId[] => Array.from({ length: n }, (_, i) => list[i] ?? '');
  const baseDesign = (): ShipDesign | undefined => (draft.baseId ? me().designs.find((d) => d.id === draft.baseId) : undefined);

  // ───────────────────────────── names ─────────────────────────────
  function uniqueName(base: string): string {
    const taken = new Set(me().designs.filter((d) => !d.retired).map((d) => d.name.trim().toLowerCase()));
    const b = base.trim().replace(/\s+(II|III|IV|V|VI|VII|VIII|IX|X)$/i, '');
    if (!taken.has(base.trim().toLowerCase())) return base.trim();
    const numerals = ['II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
    for (const n of numerals) {
      const cand = `${b.slice(0, MAX_NAME - n.length - 1)} ${n}`;
      if (!taken.has(cand.toLowerCase())) return cand;
    }
    return `${b.slice(0, MAX_NAME - 4)} ${Math.floor(Math.random() * 900 + 100)}`;
  }
  function suggestName(): string {
    const counts: Partial<Record<WeaponType, number>> = {};
    for (const id of draft.weapons) { const t = COMPONENTS[id]?.weapon?.type; if (t) counts[t] = (counts[t] ?? 0) + 1; }
    const entries = Object.entries(counts) as [WeaponType, number][];
    entries.sort((a, b) => b[1] - a[1]);
    let word = 'Sentinel';
    if (entries.length === 1 || (entries.length > 1 && entries[0][1] > entries[1][1])) {
      word = { laser: 'Lancer', railgun: 'Hammer', missile: 'Archer', fighter: 'Hive' }[entries[0][0]];
    } else if (entries.length > 1) word = 'Vanguard';
    return uniqueName(`${word} ${hull().name}`);
  }
  function autoName(): void {
    if (!draft.nameEdited) { draft.name = suggestName(); if (elName) elName.value = draft.name; }
  }

  // ───────────────────────────── draft changes ─────────────────────────────
  function newDraft(hullId?: HullId): void {
    const p = me();
    const pick = hullId ?? (p.unlockedHulls.includes('frigate') ? 'frigate' : DESIGNABLE_HULLS.find((x) => p.unlockedHulls.includes(x)) ?? 'scout');
    const hd = HULLS[pick];
    draft = { hullId: pick, weapons: pad([], hd.weaponSlots), utilities: pad([], hd.utilitySlots), name: '', nameEdited: false, baseId: null };
    selected = null; savedNote = null;
    autoName();
  }

  function loadDesign(d: ShipDesign): void {
    const hd = HULLS[d.hullId];
    if (!hd || hd.fixedDesign || !DESIGNABLE_HULLS.includes(d.hullId)) {
      ui.audio.play('error');
      ui.toast(`${d.name} is a fixed design and cannot be changed.`, 'info');
      return;
    }
    draft = {
      hullId: d.hullId, weapons: pad(d.weapons, hd.weaponSlots), utilities: pad(d.utilities, hd.utilitySlots),
      name: uniqueName(d.name), nameEdited: true, baseId: d.id,
    };
    selected = null; savedNote = null;
    elName.value = draft.name;
    ui.audio.play('select');
    renderAll();
  }

  function setHull(id: HullId): void {
    const p = me();
    const hd = HULLS[id];
    if (!p.unlockedHulls.includes(id)) {
      ui.audio.play('error');
      const t = techFor(undefined, id);
      ui.toast(`${hd.name} hull requires research${t ? `: ${t}` : ''}.`, 'bad');
      return;
    }
    if (id === draft.hullId) return;
    const w = draft.weapons.filter(Boolean); const u = draft.utilities.filter(Boolean);
    const dropped = Math.max(0, w.length - hd.weaponSlots) + Math.max(0, u.length - hd.utilitySlots);
    draft.hullId = id;
    draft.weapons = pad(w, hd.weaponSlots);
    draft.utilities = pad(u, hd.utilitySlots);
    selected = null; savedNote = null;
    autoName();
    ui.audio.play('select');
    if (dropped) ui.toast(`${dropped} part${dropped === 1 ? '' : 's'} removed — the ${hd.name} has fewer slots.`, 'info');
    renderAll();
  }

  function count(id: ComponentId, kind: SlotKind, exceptIndex = -1): number {
    return slots(kind).reduce((a, x, i) => a + (x === id && i !== exceptIndex ? 1 : 0), 0);
  }

  /** Why this part cannot be fitted right now (null = it can). */
  function blockReason(c: ComponentDef): string | null {
    const p = me();
    if (!p.unlockedComponents.includes(c.id)) {
      const t = techFor(c.id);
      return t ? `Research ${t} first` : 'Not yet researched';
    }
    if (c.weapon?.type === 'fighter' && !hull().allowsFighters) return 'Only Carrier hulls can launch fighters';
    if (slots(c.slot).length === 0) return `The ${hull().name} has no ${c.slot} slots`;
    if (c.maxPerShip !== undefined) {
      const target = selected && selected.kind === c.slot ? selected.index : -1;
      if (count(c.id, c.slot, target) >= c.maxPerShip) return `Only ${c.maxPerShip} per ship — already fitted`;
    }
    return null;
  }

  function fit(c: ComponentDef): void {
    const reason = blockReason(c);
    if (reason) { ui.audio.play('error'); ui.toast(`${c.name}: ${reason}.`, 'bad'); return; }
    const list = slots(c.slot);
    const target = selected && selected.kind === c.slot ? selected.index : list.indexOf('');
    if (target < 0) {
      ui.audio.play('error');
      ui.toast(`All ${c.slot} slots are full — click a fitted ${c.slot === 'weapon' ? 'weapon' : 'part'} to remove it first.`, 'bad');
      return;
    }
    list[target] = c.id;
    selected = null; savedNote = null;
    autoName();
    ui.audio.play('select');
    renderAll();
  }

  function clearSlot(kind: SlotKind, index: number, thenSelect: boolean): void {
    const list = slots(kind);
    if (!list[index]) return;
    list[index] = '';
    selected = thenSelect ? { kind, index } : null;
    savedNote = null;
    if (thenSelect) tab = kind;
    autoName();
    ui.audio.play('click');
    renderAll();
  }

  function onSocket(kind: SlotKind, index: number): void {
    if (slots(kind)[index]) { clearSlot(kind, index, true); return; }
    selected = selected && selected.kind === kind && selected.index === index ? null : { kind, index };
    tab = kind;
    ui.audio.play('click');
    renderSlots(); renderPalette();
  }

  function save(): void {
    const problems = validateDesign(me(), spec());
    if (problems.length) {
      ui.audio.play('error');
      ui.toast(problems[0], 'bad');
      elProblems.classList.remove('shake'); void elProblems.offsetWidth; elProblems.classList.add('shake');
      return;
    }
    try {
      const d = createDesign(ui.game, HUMAN, spec());
      ui.audio.play('build_done');
      ui.toast('Design saved — build it from any colony with a Shipyard', 'good');
      ui.emit('hint', 'design-saved');
      savedNote = `“${d.name}” saved. Build it from any colony with a Shipyard.`;
      draft.baseId = d.id;
      draft.name = uniqueName(d.name);
      draft.nameEdited = true;
      elName.value = draft.name;
      selected = null;
      ui.refresh();
      renderAll();
    } catch (err) {
      ui.audio.play('error');
      ui.toast(err instanceof Error ? err.message : 'The design could not be saved.', 'bad');
    }
  }

  function askRetire(d: ShipDesign): void {
    if (!root) return;
    ui.audio.play('click');
    modal = confirmDialog(ui, root, {
      title: `Retire ${d.name}?`,
      body: [
        h('p', { text: `“${d.name}” will disappear from your colonies' build lists.` }),
        h('p', { class: 'dim', text: 'Ships you have already built with this design keep flying and fighting exactly as before. This cannot be undone.' }),
      ],
      confirmLabel: 'Retire design', danger: true,
      onConfirm: () => {
        if (retireDesign(ui.game, HUMAN, d.id)) {
          ui.audio.play('click');
          ui.toast(`${d.name} retired`, 'info');
          if (draft.baseId === d.id) draft.baseId = null;
          ui.refresh();
          renderAll();
        } else { ui.audio.play('error'); ui.toast('Built-in designs cannot be retired.', 'bad'); }
      },
    });
  }

  // ───────────────────────────── render: saved designs ─────────────────────────────
  function renderDesigns(): void {
    const p = me();
    try { designs.platformDesign?.(p); } catch { /* optional helper */ }
    const mine = p.designs.filter((d) => !d.retired);
    const editable = mine.filter((d) => DESIGNABLE_HULLS.includes(d.hullId));
    const fixed = mine.filter((d) => !DESIGNABLE_HULLS.includes(d.hullId));
    const row = (d: ShipDesign, canEdit: boolean): HTMLElement => {
      let s: ShipStats | null = null;
      try { s = computeStats(d); } catch { s = null; }
      const el = h('div', {
        class: `sd-design${draft.baseId === d.id ? ' selected' : ''}${canEdit ? '' : ' fixed'}`,
        dataset: { design: d.id }, attrs: { tabindex: canEdit ? 0 : -1, role: 'button' },
        onclick: () => loadDesign(d),
        onkeydown: (ev: KeyboardEvent) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); loadDesign(d); } },
      },
        silhouette(d.hullId, 'mini'),
        h('div', { class: 'grow sd-design-main' },
          h('div', { class: 'sd-design-name' }, h('span', { text: d.name }),
            d.builtIn && canEdit ? h('span', { class: 'badge sd-tag', text: 'Built-in' }) : null),
          h('div', { class: 'sd-design-meta' },
            h('span', { text: HULLS[d.hullId]?.name ?? d.hullId }),
            s ? h('span', { class: 'c-production', text: `${ICON.cost} ${fmt(s.cost)}` }) : null,
            s && canEdit ? h('span', { class: 'sd-power', text: `Power ${fmt(s.power)}` }) : null,
            d.builtIn && !canEdit ? h('span', { class: 'faint', text: 'fixed' }) : null,
          ),
        ),
        !d.builtIn ? h('button', {
          class: 'btn btn-ghost btn-small sd-retire', attrs: { 'data-action': 'retire', 'aria-label': `Retire ${d.name}` },
          onclick: (ev: MouseEvent) => { ev.stopPropagation(); askRetire(d); },
        }, 'Retire') : null,
      );
      if (canEdit) tip(el, 'Click to open a copy in the editor. The original stays as it is.');
      else tip(el, d.hullId === 'platform'
        ? 'Defence Platforms are built as a colony building. They upgrade themselves with your best researched parts.'
        : 'The Outpost Ship claims new star systems. Its design is fixed.');
      return el;
    };
    setChildren(elDesigns,
      h('button', { class: 'btn btn-primary sd-new', attrs: { 'data-action': 'new' },
        onclick: () => { ui.audio.play('click'); newDraft(draft.hullId); renderAll(); } }, '+ New design'),
      h('div', { class: 'sd-design-list' },
        editable.map((d) => row(d, true)),
        fixed.length ? h('div', { class: 'sc-section-title sd-fixed-title', text: 'Fixed designs' }) : null,
        fixed.map((d) => row(d, false)),
      ),
      h('div', { class: 'sd-list-note', text: 'Click a design to edit a copy of it. Retiring hides a design from build lists — ships already built keep it.' }),
    );
  }

  // ───────────────────────────── render: hull picker ─────────────────────────────
  function renderHulls(): void {
    const p = me();
    setChildren(elHulls, DESIGNABLE_HULLS.map((id) => {
      const hd = HULLS[id];
      const unlocked = p.unlockedHulls.includes(id);
      const el = h('button', {
        class: `sd-hull${id === draft.hullId ? ' selected' : ''}${unlocked ? '' : ' locked'}`, dataset: { hull: id },
        attrs: { 'aria-pressed': id === draft.hullId, 'aria-disabled': !unlocked },
        onclick: () => setHull(id),
      },
        h('div', { class: 'sd-hull-pic' }, silhouette(id, `s${hd.size}`)),
        h('div', { class: 'sd-hull-info' },
          h('div', { class: 'sd-hull-top' }, h('span', { class: 'sd-hull-name', text: hd.name }), h('span', { class: 'sd-hull-size', text: `Size ${hd.size}` })),
          unlocked
            ? [
              h('div', { class: 'sd-hull-slots', text: `${hd.weaponSlots} weapon${hd.weaponSlots === 1 ? '' : 's'}, ${hd.utilitySlots} utilit${hd.utilitySlots === 1 ? 'y' : 'ies'}` }),
              h('div', { class: 'sd-hull-base' },
                h('span', { style: `color:${COLOR.hull}`, text: `${ICON.hull}${hd.hull}` }),
                h('span', { style: `color:${COLOR.armour}`, text: `${ICON.armour}${hd.armour}` }),
                h('span', { style: `color:${COLOR.shields}`, text: `${ICON.shields}${hd.shields}` }),
                h('span', { class: 'c-production', text: `${ICON.cost}${hd.cost}` })),
            ]
            : h('div', { class: 'sd-hull-locked' }, icon('lock', undefined, 11), h('span', { text: `Requires research: ${techFor(undefined, id) ?? 'unknown'}` })),
        ),
      );
      tip(el, () => h('div', {},
        h('h4', { text: `${hd.name} hull` }),
        h('div', { text: hd.description }),
        h('div', { class: 'dim', style: 'margin-top:4px', text: `${hd.weaponSlots} weapon slot${hd.weaponSlots === 1 ? '' : 's'} · ${hd.utilitySlots} utility slot${hd.utilitySlots === 1 ? '' : 's'} · Hull ${hd.hull} · Armour ${hd.armour} · Shields ${hd.shields} · Speed ${hd.speed} · Evasion ${hd.evasion}% · Upkeep ${hd.upkeep}/turn` }),
        hd.allowsFighters ? h('div', { style: `color:${COLOR.fighter};margin-top:4px`, text: 'The only hull that can carry fighter wings.' }) : null,
        unlocked ? null : h('div', { class: 'warn', style: 'margin-top:4px', text: `Locked — research ${techFor(undefined, id) ?? 'the right technology'} to unlock it.` }),
      ));
      return el;
    }));
  }

  // ───────────────────────────── render: schematic + sockets ─────────────────────────────
  function socket(kind: SlotKind, index: number): HTMLElement {
    const id = slots(kind)[index];
    const c = id ? COMPONENTS[id] : undefined;
    const isSel = !!selected && selected.kind === kind && selected.index === index;
    const invalid = !!c && ((c.weapon?.type === 'fighter' && !hull().allowsFighters) || !me().unlockedComponents.includes(c.id));
    const el = h('button', {
      class: `sd-socket ${kind}${c ? ' filled' : ' empty'}${isSel ? ' selected' : ''}${invalid ? ' invalid' : ''}`,
      style: c ? `--part:${componentColor(c)}` : undefined,
      dataset: { slot: `${kind}-${index}` },
      attrs: { 'aria-label': c ? `${kind} slot ${index + 1}: ${c.name}. Click to remove.` : `Empty ${kind} slot ${index + 1}. Click, then pick a part.` },
      onclick: () => onSocket(kind, index),
      oncontextmenu: (ev: MouseEvent) => { ev.preventDefault(); clearSlot(kind, index, false); },
    });
    if (c) {
      const sub = c.weapon ? `${c.weapon.damage} dmg · range ${c.weapon.range}` : effectLines(c).slice(0, 2).join(' · ');
      el.append(componentIcon(c, 16),
        h('span', { class: 'sd-socket-text' }, h('span', { class: 'sd-socket-name', text: c.name }), h('span', { class: 'sd-socket-sub', text: sub })),
        h('span', { class: 'sd-socket-x' }, icon('close', undefined, 9)));
      tip(el, `${c.name} — click to remove it (or right-click).`);
    } else {
      el.append(h('span', { class: 'sd-socket-plus', text: '+' }),
        h('span', { class: 'sd-socket-text' },
          h('span', { class: 'sd-socket-name', text: isSel ? 'Pick a part →' : 'Empty' }),
          h('span', { class: 'sd-socket-sub', text: kind === 'weapon' ? 'weapon slot' : 'utility slot' })));
    }
    return el;
  }

  function renderSlots(): void {
    hideTip();
    const hd = hull();
    const wFilled = draft.weapons.filter(Boolean).length; const uFilled = draft.utilities.filter(Boolean).length;
    const pips = (kind: SlotKind): HTMLElement[] => slots(kind).map((id, i, arr) => {
      const c = COMPONENTS[id];
      const x = 26 + ((i + 0.5) / arr.length) * 50;
      return h('span', {
        class: `sd-pip${c ? ' on' : ''}`,
        style: `left:${x}%;top:${kind === 'weapon' ? 36 : 64}%;${c ? `--part:${componentColor(c)}` : ''}`,
      });
    });
    setChildren(elSlots,
      h('div', { class: 'sd-schematic' },
        h('div', { class: `sd-ship size-${hd.size}` }, silhouette(draft.hullId, 'big'), pips('weapon'), pips('utility')),
        h('div', { class: 'sd-schematic-label' },
          h('div', { class: 'sd-schematic-hull', text: `${hd.name} class` }),
          h('div', { class: 'dim', text: hd.description }),
        ),
      ),
      h('div', { class: 'sd-slot-head' },
        h('span', { class: 'sd-slot-title' }, icon('laser', '#ff9fb0', 12), ' Weapon slots'),
        h('span', { class: `sd-slot-count${wFilled < hd.weaponSlots ? ' open' : ''}`, text: `${wFilled} / ${hd.weaponSlots} fitted` })),
      h('div', { class: 'sd-sockets' }, draft.weapons.map((_, i) => socket('weapon', i))),
      h('div', { class: 'sd-slot-head' },
        h('span', { class: 'sd-slot-title' }, icon('special', '#9fd8ff', 12), ' Utility slots'),
        h('span', { class: `sd-slot-count${uFilled < hd.utilitySlots ? ' open' : ''}`, text: `${uFilled} / ${hd.utilitySlots} fitted` })),
      h('div', { class: 'sd-sockets' }, draft.utilities.map((_, i) => socket('utility', i))),
      h('div', { class: 'sd-slot-hint', text: 'Click a part on the right to fit it. Click a fitted part to remove it.' }),
    );
  }

  // ───────────────────────────── render: palette ─────────────────────────────
  function partRow(c: ComponentDef): HTMLElement {
    const reason = blockReason(c);
    const lockedPart = !me().unlockedComponents.includes(c.id);
    const w = c.weapon;
    const nums = w
      ? `${w.damage} dmg · range ${w.range} · ${w.accuracy}% hit · ${cooldownText(w.cooldown)}`
      : effectLines(c).join(' · ');
    const el = h('button', {
      class: `sd-part${reason ? ' blocked' : ''}${lockedPart ? ' locked' : ''}`, style: `--part:${componentColor(c)}`,
      dataset: { component: c.id }, attrs: { 'aria-disabled': !!reason },
      onclick: () => fit(c),
    },
      h('span', { class: 'sd-part-icon' }, componentIcon(c, 16)),
      h('span', { class: 'sd-part-main' },
        h('span', { class: 'sd-part-top' }, h('span', { class: 'sd-part-name', text: c.name }),
          h('span', { class: 'sd-part-cost c-production', text: `${ICON.cost} ${c.cost}` })),
        h('span', { class: 'sd-part-nums', text: nums }),
        reason
          ? h('span', { class: 'sd-part-reason' }, icon(lockedPart ? 'lock' : 'close', undefined, 9), ` ${reason}`)
          : (c.counterHint ? h('span', { class: 'sd-part-hint', text: c.counterHint }) : null),
      ),
    );
    tip(el, () => h('div', {},
      h('h4', { text: c.name }), h('div', { text: c.description }),
      w ? h('div', { class: 'dim', style: 'margin-top:4px', text: `vs Shields ×${COUNTER_TABLE[w.type].shields} · vs Armour ×${COUNTER_TABLE[w.type].armour} · vs Hull ×${COUNTER_TABLE[w.type].hull}` }) : null,
      c.maxPerShip ? h('div', { class: 'dim', text: `Maximum ${c.maxPerShip} per ship.` }) : null,
      reason ? h('div', { class: 'warn', style: 'margin-top:4px', text: reason }) : null,
    ));
    return el;
  }

  function renderPalette(): void {
    const p = me();
    const old = elPalette.querySelector('.sd-part-list');
    const scrollTop = old ? old.scrollTop : 0;
    const list = h('div', { class: 'sd-part-list' });
    const all = COMPONENT_LIST.filter((c) => c.slot === tab);
    const unlocked = all.filter((c) => p.unlockedComponents.includes(c.id));
    const locked = all.filter((c) => !p.unlockedComponents.includes(c.id));
    const group = (title: string, color: string, note: string, iconEl: HTMLElement, items: ComponentDef[]): void => {
      if (!items.length) return;
      list.appendChild(h('div', { class: 'sd-group', style: `--part:${color}` },
        h('div', { class: 'sd-group-head' }, iconEl, h('span', { class: 'sd-group-name', text: title }), h('span', { class: 'sd-group-note', text: note })),
        items.map(partRow)));
    };
    if (tab === 'weapon') {
      const note: Record<WeaponType, string> = {
        laser: 'strip shields', railgun: 'crack armour', missile: 'long range', fighter: hull().allowsFighters ? 'kill big ships' : 'carriers only',
      };
      for (const t of WEAPON_TYPES) group(WEAPON_PLURAL[t], COLOR[t], note[t], icon(t, COLOR[t], 13), unlocked.filter((c) => c.weapon?.type === t));
    } else {
      for (const g of UTILITY_GROUPS) group(g.name, g.color, g.note, icon(g.id, g.color, 13), unlocked.filter((c) => utilityGroup(c) === g.id));
    }
    if (!unlocked.length) list.appendChild(h('div', { class: 'sd-empty', text: 'Nothing researched here yet.' }));
    if (locked.length) {
      list.appendChild(h('div', { class: 'sd-group locked-group' },
        h('div', { class: 'sd-group-head' }, icon('lock', undefined, 12), h('span', { class: 'sd-group-name', text: 'Not yet researched' }),
          h('span', { class: 'sd-group-note', text: `${locked.length} more` })),
        locked.map(partRow)));
    }
    const sel = selected;
    const tabBtn = (k: SlotKind, label: string): HTMLElement => {
      const free = slots(k).filter((x) => !x).length;
      return h('button', {
        class: `sd-tab${tab === k ? ' active' : ''}`, dataset: { tab: k }, attrs: { role: 'tab', 'aria-selected': tab === k },
        onclick: () => { if (tab !== k) { tab = k; if (selected && selected.kind !== k) selected = null; ui.audio.play('click'); renderSlots(); renderPalette(); } },
      }, label, h('span', { class: `sd-tab-free${free ? '' : ' none'}`, text: free ? `${free} free` : 'full' }));
    };
    setChildren(elPalette,
      h('div', { class: 'sd-tabs', attrs: { role: 'tablist' } }, tabBtn('weapon', 'Weapons'), tabBtn('utility', 'Utilities')),
      h('div', { class: `sd-target${sel ? ' on' : ''}`, text: sel ? `Choosing a part for ${sel.kind} slot ${sel.index + 1}` : `Click a part to fit it in the first free ${tab} slot` }),
      list,
    );
    list.scrollTop = scrollTop;
  }

  // ───────────────────────────── render: stats ─────────────────────────────
  function delta(now: number, base: number | undefined, lowerIsBetter = false, suffix = ''): HTMLElement | null {
    if (base === undefined) return null;
    const d = Math.round((now - base) * 100) / 100;
    if (d === 0) return null;
    const better = lowerIsBetter ? d < 0 : d > 0;
    return h('span', { class: `sd-delta ${better ? 'good' : 'bad'}`, text: `${d > 0 ? '+' : '−'}${fmt(Math.abs(d))}${suffix}` });
  }

  function renderStats(): void {
    const s = computeStats(draft);
    const bd = baseDesign();
    let b: ShipStats | undefined;
    try { b = bd ? computeStats(bd) : undefined; } catch { b = undefined; }
    const hd = hull();
    const scale = Math.max(s.hull, s.armour, s.shields, b?.hull ?? 0, b?.armour ?? 0, b?.shields ?? 0, 1) * 1.08;
    const bar = (key: 'hull' | 'armour' | 'shields', label: string): HTMLElement => tip(h('div', { class: 'sd-bar-row', dataset: { stat: key } },
      h('span', { class: 'sd-bar-label', style: `color:${COLOR[key]}`, text: `${ICON[key]} ${label}` }),
      h('div', { class: `statbar ${key} sd-bar` }, h('span', { style: `width:${(s[key] / scale) * 100}%` })),
      h('span', { class: 'sd-bar-val mono' }, fmt(s[key]), delta(s[key], b?.[key])),
    ), STAT_HELP[key]);
    const cell = (key: string, label: string, value: string, d: HTMLElement | null, cls = ''): HTMLElement => tip(h('div', { class: `sd-stat ${cls}`, dataset: { stat: key } },
      h('span', { class: 'sd-stat-label', text: label }),
      h('span', { class: 'sd-stat-val mono' }, value, d),
    ), STAT_HELP[key]);

    // weapons summary (identical weapons grouped)
    const groups = new Map<string, { w: ShipStats['weapons'][number]; n: number }>();
    for (const w of s.weapons) { const g = groups.get(w.componentId); if (g) g.n += 1; else groups.set(w.componentId, { w, n: 1 }); }
    const mult = (type: WeaponType, layer: 'shields' | 'armour' | 'hull', label: string): HTMLElement => {
      const m = weaponMultiplier(type, layer);
      return h('span', { class: `sd-mult ${m > 1 ? 'good' : m < 1 ? 'bad' : ''}`, text: `${label} ×${m}` });
    };
    const weaponRows = [...groups.values()].map(({ w, n }) => h('div', { class: 'sd-wrow', style: `--part:${COLOR[w.type]}` },
      h('div', { class: 'sd-wrow-top' }, icon(w.type, COLOR[w.type], 13),
        h('span', { class: 'sd-wrow-name', text: `${n > 1 ? `${n}× ` : ''}${w.name}` }),
        h('span', { class: 'sd-wrow-type', text: WEAPON_LABEL[w.type] })),
      h('div', { class: 'sd-wrow-nums', text: `${w.damage} damage · range ${w.range} · ${w.accuracy}% accuracy · ${cooldownText(w.cooldown)}` }),
      h('div', { class: 'sd-wrow-mults' }, mult(w.type, 'shields', 'vs Shields'), mult(w.type, 'armour', 'vs Armour'), mult(w.type, 'hull', 'vs Hull')),
    ));

    const sw = strengthsAndWeaknesses(s);
    setChildren(elStats,
      h('div', { class: 'sd-stats-head' },
        tip(h('div', { class: 'sd-power-box', dataset: { stat: 'power' } },
          h('span', { class: 'sd-power-label', text: 'Power' }),
          h('span', { class: 'sd-power-num mono' }, fmt(s.power), delta(s.power, b?.power))), STAT_HELP.power),
        h('div', { class: 'sd-compare dim', text: bd ? `Changes shown against ${bd.name}` : `New ${hd.name} design` }),
      ),
      bar('hull', 'Hull'), bar('armour', 'Armour'), bar('shields', 'Shields'),
      h('div', { class: 'sd-stat-grid' },
        cell('speed', `${ICON.speed} Speed`, String(s.speed), delta(s.speed, b?.speed)),
        cell('tacticalSpeed', 'Battle speed', String(s.tacticalSpeed), delta(s.tacticalSpeed, b?.tacticalSpeed)),
        cell('sensorRange', `${ICON.sensor} Sensor range`, String(s.sensorRange), delta(s.sensorRange, b?.sensorRange)),
        cell('evasion', 'Evasion', `${s.evasion}%`, delta(s.evasion, b?.evasion, false, '%')),
        cell('pointDefence', 'Point defence', String(s.pointDefence), delta(s.pointDefence, b?.pointDefence), s.pointDefence ? '' : 'zero'),
        cell('flak', 'Flak', String(s.flak), delta(s.flak, b?.flak), s.flak ? '' : 'zero'),
        cell('cost', `${ICON.cost} Cost`, fmt(s.cost), delta(s.cost, b?.cost, true)),
        cell('upkeep', `${ICON.upkeep} Upkeep`, `${fmt(s.upkeep)}/turn`, delta(s.upkeep, b?.upkeep, true)),
      ),
      h('div', { class: 'sc-section-title', text: 'Weapons' }),
      weaponRows.length ? h('div', { class: 'sd-wlist' }, weaponRows) : h('div', { class: 'sd-empty', text: 'No weapons fitted yet.' }),
      h('div', { class: 'sc-section-title', text: 'Strengths & weaknesses' }),
      h('div', { class: 'sd-sw' },
        sw.good.map((t) => h('div', { class: 'sd-sw-row good' }, icon('check', undefined, 11), h('span', { text: t }))),
        sw.bad.map((t) => h('div', { class: 'sd-sw-row bad' }, h('span', { class: 'sd-sw-warn', text: ICON.warning }), h('span', { text: t }))),
      ),
    );
  }

  // ───────────────────────────── render: name + save ─────────────────────────────
  function renderSave(): void {
    const problems = validateDesign(me(), spec());
    const empty = draft.weapons.filter((x) => !x).length + draft.utilities.filter((x) => !x).length;
    const warnings: string[] = [];
    if (empty) warnings.push(`${empty} empty slot${empty === 1 ? '' : 's'} — you can save, but you are paying for space you are not using.`);
    if (!draft.weapons.some(Boolean) && hull().weaponSlots > 0) warnings.push('No weapons fitted — this ship cannot fight.');
    elNameCount.textContent = `${draft.name.trim().length} / ${MAX_NAME}`;
    elNameCount.classList.toggle('bad', draft.name.trim().length > MAX_NAME);
    elSave.classList.toggle('is-disabled', problems.length > 0);
    elSave.setAttribute('aria-disabled', String(problems.length > 0));
    setChildren(elProblems,
      problems.map((t) => h('div', { class: 'sd-problem bad' }, h('span', { text: ICON.warning }), h('span', { text: t }))),
      !problems.length ? warnings.map((t) => h('div', { class: 'sd-problem warn' }, h('span', { text: ICON.warning }), h('span', { text: t }))) : null,
      !problems.length && savedNote ? h('div', { class: 'sd-problem good' }, icon('check', undefined, 11), h('span', { text: savedNote })) : null,
      !problems.length && !warnings.length && !savedNote ? h('div', { class: 'sd-problem ok' }, icon('check', undefined, 11), h('span', { text: 'Ready to save.' })) : null,
    );
  }

  function renderAll(): void {
    if (!root || !ui.state) return;
    hideTip();
    renderDesigns(); renderHulls(); renderSlots(); renderPalette(); renderStats(); renderSave();
  }

  function cheatSheet(): HTMLElement {
    const item = (t: WeaponType, does: string, stop: string): HTMLElement => h('div', { class: 'sd-cheat-item', style: `--part:${COLOR[t]}` },
      icon(t, COLOR[t], 14), h('b', { text: WEAPON_PLURAL[t] }), h('span', { text: does }),
      h('span', { class: 'sd-cheat-arrow', text: '· stopped by' }), h('em', { text: stop }));
    return h('div', { class: 'sd-cheat' },
      h('span', { class: 'sd-cheat-title', text: 'What beats what' }),
      item('laser', 'strip shields', 'Armour'),
      item('railgun', 'crack armour', 'Shields'),
      item('missile', 'hit from far away', 'Point defence'),
      item('fighter', 'kill big ships', 'Flak'),
      h('span', { class: 'sd-cheat-order', text: 'Damage hits Shields → Armour → Hull' }),
    );
  }

  return {
    mount(el) {
      root = el;
      if (!ui.state) { el.appendChild(screenHeader(ui, 'Ship Designer', 'Start a game to design ships.')); return; }
      tab = 'weapon';
      elDesigns = h('div', { class: 'panel-body sd-designs-body' });
      elHulls = h('div', { class: 'sd-hulls' });
      elSlots = h('div', { class: 'sd-slots' });
      elPalette = h('div', { class: 'sd-palette-body' });
      elStats = h('div', { class: 'panel-body sd-stats-body' });
      elProblems = h('div', { class: 'sd-problems', attrs: { 'aria-live': 'polite' } });
      elNameCount = h('span', { class: 'sd-name-count mono' });
      elName = h('input', {
        type: 'text', class: 'sd-name', id: 'sd-name', attrs: { autocomplete: 'off', spellcheck: 'false', placeholder: 'Name your design' },
        oninput: () => { draft.name = elName.value; draft.nameEdited = true; savedNote = null; renderSave(); },
        onkeydown: (ev: KeyboardEvent) => { if (ev.key === 'Enter') save(); if (ev.key !== 'Escape') ev.stopPropagation(); },
      });
      elSave = h('button', { class: 'btn btn-primary sd-save', attrs: { 'data-action': 'save' }, onclick: save }, 'Save design');
      newDraft();
      el.append(
        screenHeader(ui, 'Ship Designer', 'Pick a hull, fit weapons and utilities, then save. Saved designs can be built at any colony with a Shipyard.'),
        h('div', { class: 'sd-layout' },
          h('div', { class: 'panel sd-col sd-designs' }, h('div', { class: 'panel-title' }, 'Your designs'), elDesigns),
          h('div', { class: 'sd-col sd-centre' },
            h('div', { class: 'panel sd-hull-panel' },
              h('div', { class: 'panel-title' }, h('span', { text: '1 · Choose a hull' }), h('span', { class: 'sd-step-note', text: 'Bigger hulls carry more, cost more and move slower' })),
              elHulls),
            h('div', { class: 'panel sd-slot-panel' },
              h('div', { class: 'panel-title' }, h('span', { text: '2 · Fit weapons & utilities' })),
              elSlots),
            h('div', { class: 'panel sd-save-panel' },
              h('div', { class: 'panel-title' }, h('span', { text: '3 · Name & save' })),
              h('div', { class: 'panel-body' },
                h('div', { class: 'sd-save-row' },
                  h('label', { attrs: { for: 'sd-name' }, text: 'Design name' }), elName, elNameCount, elSave),
                elProblems)),
          ),
          h('div', { class: 'panel sd-col sd-palette' }, h('div', { class: 'panel-title' }, 'Parts'), elPalette),
          h('div', { class: 'panel sd-col sd-stats' }, h('div', { class: 'panel-title' }, 'Live stats'), elStats),
        ),
        cheatSheet(),
      );
      renderAll();
    },
    unmount() { modal?.close(); modal = null; hideTip(); root = null; },
    onStateChange() { renderAll(); },
    canClose() {
      if (modal?.open) { modal.close(); return false; }
      return true;
    },
  };
}
