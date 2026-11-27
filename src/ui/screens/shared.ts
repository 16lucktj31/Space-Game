/** Helpers shared by the research / designer / diplomacy screens: header, tooltip, confirm dialog, icons. */
import type { ComponentDef, WeaponType } from '../../core/types';
import type { UI } from '../app';
import { append, COLOR, h } from '../dom';
import './shared.css';

type Child = Parameters<typeof append>[1];

// ───────────────────────────── icons (inline SVG, 16×16) ─────────────────────────────

const S = 'fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"';
const F = 'fill="currentColor"';
const ICONS = {
  laser: `<path d="M2 14 10 6" ${S} stroke-width="2.2"/><path d="m12 .8 1 2.2 2.2 1-2.2 1-1 2.2-1-2.2-2.2-1 2.2-1z" ${F}/>`,
  railgun: `<rect x="1" y="6.4" width="8.5" height="3.2" rx="1" ${F}/><path d="m10.5 3.6 4.8 4.4-4.8 4.4z" ${F}/>`,
  missile: `<path d="M14.2 1.8c-3.4 0-6 1.6-7.8 4.4L4 6.6 2 9.4l2.6.4 1.6 1.6.4 2.6 2.8-2 .4-2.4c2.8-1.8 4.4-4.4 4.4-7.8z" ${F}/><path d="m1.6 14.4 2.2-2.2" ${S} stroke-width="1.6"/>`,
  fighter: `<path d="m8 1 1.8 5.6L15 10.4v2l-5-1.4-.8 3.4H6.8L6 11l-5 1.4v-2l5.2-3.8z" ${F}/>`,
  shields: `<circle cx="8" cy="8" r="6" ${S} stroke-width="1.7"/><circle cx="8" cy="8" r="2.3" ${F}/>`,
  armour: `<path d="M8 1.2 14 3.4v4.4c0 3.4-2.4 5.8-6 7-3.6-1.2-6-3.6-6-7V3.4z" ${F}/>`,
  pd: `<circle cx="8" cy="8" r="4.4" ${S} stroke-width="1.6"/><path d="M8 .8v3.4M8 11.8v3.4M.8 8h3.4M11.8 8h3.4" ${S} stroke-width="1.6"/>`,
  flak: `<path d="M8 1v3.2M8 11.8V15M1 8h3.2M11.8 8H15M3 3l2.3 2.3M10.7 10.7 13 13M13 3l-2.3 2.3M5.3 10.7 3 13" ${S} stroke-width="1.6"/><circle cx="8" cy="8" r="1.7" ${F}/>`,
  engine: `<path d="m2 3 5 5-5 5M8.5 3l5 5-5 5" ${S} stroke-width="2.2"/>`,
  sensor: `<circle cx="3.4" cy="12.6" r="1.8" ${F}/><path d="M3 7.4a5.6 5.6 0 0 1 5.6 5.6M3 2.6A10.4 10.4 0 0 1 13.4 13" ${S} stroke-width="1.7"/>`,
  special: `<path d="M8 1.4 14.6 8 8 14.6 1.4 8z" ${S} stroke-width="1.6"/><circle cx="8" cy="8" r="1.9" ${F}/>`,
  hull: `<path d="M.8 4.4 4 5.6h5.2L15.4 8l-6.2 2.4H4L.8 11.6 2.6 8z" ${F}/>`,
  building: `<path d="M1.6 14.4V7.6L5.8 5v2.6L10 5v9.4zM11.2 14.4V1.8h3.2v12.6z" ${F}/>`,
  bonus: `<path d="M8 2.4v11.2M2.4 8h11.2" ${S} stroke-width="2.6"/>`,
  project: `<circle cx="8" cy="8" r="3" ${F}/><circle cx="8" cy="8" r="6.4" ${S} stroke-width="1.3" stroke-dasharray="2.4 1.6"/>`,
  check: `<path d="m2.6 8.6 3.4 3.4 7.4-8" ${S} stroke-width="2.4"/>`,
  lock: `<rect x="3" y="7" width="10" height="7.4" rx="1.4" ${F}/><path d="M5.2 7V5a2.8 2.8 0 0 1 5.6 0v2" ${S} stroke-width="1.7"/>`,
  close: `<path d="m3.4 3.4 9.2 9.2M12.6 3.4l-9.2 9.2" ${S} stroke-width="2.2"/>`,
  war: `<path d="M2 2l8.6 8.6M14 2 5.4 10.6M9.4 12.8l3.4-3.4M6.6 12.8 3.2 9.4M11.6 11.6 14 14M4.4 11.6 2 14" ${S} stroke-width="1.7"/>`,
  peace: `<circle cx="8" cy="8" r="6.2" ${S} stroke-width="1.6"/><path d="M8 1.8v12.4M8 8l-4.2 4.4M8 8l4.2 4.4" ${S} stroke-width="1.6"/>`,
  pact: `<path d="M1.2 6.2 4.4 4l3 1.4 1.4-.8 2.8.4 3.2 1.6v4l-2 .2-3.4 2.6-2-.4-3.6-2.6H1.2z" ${S} stroke-width="1.5"/><path d="m7.4 5.4-2 2.4 1.6.8 2-1.6 3.8 3.4" ${S} stroke-width="1.5"/>`,
  unknown: `<path d="M5.4 5.6a2.7 2.7 0 1 1 3.8 2.5c-.8.4-1.2 1-1.2 2" ${S} stroke-width="2"/><circle cx="8" cy="13.2" r="1.2" ${F}/>`,
  skull: `<path d="M8 1.4c-3.4 0-5.6 2.2-5.6 5.2 0 1.8.8 3 2 3.8v2.2h7.200v-2.2c1.200-.8 2-2 2-3.8 0-3-2.200-5.200-5.600-5.200z" ${F}/><circle cx="5.800" cy="7" r="1.400" fill="#06101e"/><circle cx="10.200" cy="7" r="1.400" fill="#06101e"/><path d="M6.4 14.600h3.200" ${S} stroke-width="1.400"/>`,
  star: `<path d="m8 1 2.100 4.500 4.900.600-3.600 3.400.900 4.900L8 12l-4.300 2.400.900-4.900L1 6.100l4.900-.600z" ${F}/>`,
} as const;
export type IconName = keyof typeof ICONS;

/** A small inline SVG icon that inherits (or is given) a colour. */
export function icon(name: IconName, color?: string, size = 14): HTMLElement {
  return h('span', {
    class: 'ico',
    style: color ? `color:${color}` : undefined,
    html: `<svg viewBox="0 0 16 16" width="${size}" height="${size}" aria-hidden="true">${ICONS[name]}</svg>`,
  });
}

// ───────────────────────────── screen header ─────────────────────────────

export function screenHeader(ui: UI, title: string, blurb: string, ...extra: Child[]): HTMLElement {
  return h('div', { class: 'screen-header sc-header' },
    h('div', { class: 'sc-title' },
      h('h2', { text: title }),
      h('div', { class: 'sc-blurb', text: blurb }),
    ),
    h('div', { class: 'grow' }),
    extra,
    h('button', {
      class: 'btn sc-close', attrs: { 'data-action': 'close', 'aria-label': 'Close' },
      onclick: () => { ui.audio.play('close'); ui.closeScreen(); },
    }, 'Close ', h('span', { class: 'kbd', text: 'Esc' })),
  );
}

// ───────────────────────────── tooltip ─────────────────────────────

let tipEl: HTMLElement | null = null;

function ensureTip(cls: string): HTMLElement {
  if (!tipEl) { tipEl = h('div', { class: 'tooltip' }); document.body.appendChild(tipEl); }
  tipEl.className = `tooltip sc-tip ${cls}`;
  return tipEl;
}

export function hideTip(): void {
  if (tipEl) { tipEl.remove(); tipEl = null; }
}

function place(el: HTMLElement, x: number, y: number): void {
  const w = el.offsetWidth; const hh = el.offsetHeight;
  const vw = window.innerWidth; const vh = window.innerHeight;
  el.style.left = `${Math.round(Math.max(8, Math.min(x, vw - w - 8)))}px`;
  el.style.top = `${Math.round(Math.max(8, Math.min(y, vh - hh - 8)))}px`;
}

/** Show a tooltip beside a rectangle (to the right if there is room, else to the left). */
export function showTipBeside(rect: DOMRect, content: Child, cls = ''): void {
  const el = ensureTip(cls);
  el.replaceChildren();
  append(el, content);
  const w = el.offsetWidth;
  const right = rect.right + 12;
  const x = right + w + 8 <= window.innerWidth ? right : rect.left - w - 12;
  place(el, x, rect.top - 6);
}

/** Simple hover/focus tooltip for any element. `content` may be a function so it is always fresh. */
export function tip(el: HTMLElement, content: Child | (() => Child)): HTMLElement {
  const get = (): Child => (typeof content === 'function' ? (content as () => Child)() : content);
  const show = (ev: MouseEvent | FocusEvent): void => {
    const c = get();
    if (c === null || c === undefined || c === false || c === '') return;
    const t = ensureTip('');
    t.replaceChildren();
    append(t, c);
    if (ev instanceof MouseEvent) place(t, ev.clientX + 14, ev.clientY + 18);
    else { const r = el.getBoundingClientRect(); place(t, r.left, r.bottom + 6); }
  };
  el.addEventListener('mouseenter', show);
  el.addEventListener('mousemove', (ev) => { if (tipEl) place(tipEl, ev.clientX + 14, ev.clientY + 18); });
  el.addEventListener('mouseleave', hideTip);
  el.addEventListener('focus', show);
  el.addEventListener('blur', hideTip);
  return el;
}

// ───────────────────────────── confirm dialog ─────────────────────────────

export interface Modal { close(): void; readonly open: boolean }

export function confirmDialog(ui: UI, root: HTMLElement, opts: {
  title: string; body: Child; confirmLabel: string; cancelLabel?: string; danger?: boolean; onConfirm: () => void;
}): Modal {
  let open = true;
  const close = (): void => { if (!open) return; open = false; backdrop.remove(); };
  const confirmBtn = h('button', {
    class: `btn ${opts.danger ? 'btn-danger' : 'btn-primary'}`, attrs: { 'data-action': 'confirm' },
    onclick: () => { close(); opts.onConfirm(); },
  }, opts.confirmLabel);
  const backdrop = h('div', { class: 'sc-modal-backdrop', onmousedown: (ev: MouseEvent) => { if (ev.target === backdrop) close(); } },
    h('div', { class: `panel sc-modal${opts.danger ? ' danger' : ''}`, attrs: { role: 'dialog', 'aria-modal': 'true' } },
      h('div', { class: 'panel-title' }, opts.title),
      h('div', { class: 'panel-body sc-modal-body' }, opts.body),
      h('div', { class: 'sc-modal-actions' },
        h('button', { class: 'btn btn-ghost', attrs: { 'data-action': 'cancel' }, onclick: () => { ui.audio.play('click'); close(); } }, opts.cancelLabel ?? 'Cancel'),
        confirmBtn,
      ),
    ),
  );
  root.appendChild(backdrop);
  confirmBtn.focus();
  return { close, get open() { return open; } };
}

/** "1 turn" / "5 turns" / "never". */
export function turnsText(n: number): string {
  if (!isFinite(n)) return 'never';
  return `${n.toLocaleString('en-GB')} turn${n === 1 ? '' : 's'}`;
}

// ───────────────────────────── component / weapon wording ─────────────────────────────


export const WEAPON_TYPES: WeaponType[] = ['laser', 'railgun', 'missile', 'fighter'];
export const WEAPON_LABEL: Record<WeaponType, string> = { laser: 'Laser', railgun: 'Railgun', missile: 'Missile', fighter: 'Fighters' };
export const WEAPON_PLURAL: Record<WeaponType, string> = { laser: 'Lasers', railgun: 'Railguns', missile: 'Missiles', fighter: 'Fighters' };

export type UtilityGroup = 'pd' | 'flak' | 'shields' | 'armour' | 'engine' | 'sensor' | 'special';
export const UTILITY_GROUPS: { id: UtilityGroup; name: string; color: string; note: string }[] = [
  { id: 'pd', name: 'Point defence', color: COLOR.missile, note: 'stops missiles' },
  { id: 'flak', name: 'Flak', color: COLOR.fighter, note: 'stops fighters' },
  { id: 'shields', name: 'Shields', color: COLOR.shields, note: 'refill after each battle' },
  { id: 'armour', name: 'Armour', color: COLOR.armour, note: 'stays damaged until repaired' },
  { id: 'engine', name: 'Engines', color: '#9db7ff', note: 'one per ship' },
  { id: 'sensor', name: 'Sensors', color: '#6ee7ff', note: 'one per ship' },
  { id: 'special', name: 'Special', color: '#b48cff', note: 'one per ship' },
];

export function utilityGroup(c: ComponentDef): UtilityGroup {
  const e = c.effects ?? {};
  if (e.pointDefence) return 'pd';
  if (e.flak) return 'flak';
  if (e.shields) return 'shields';
  if (e.armour) return 'armour';
  if (e.cloak || e.repair) return 'special';
  if (e.speed || e.tacticalSpeed) return 'engine';
  if (e.sensorRange) return 'sensor';
  return 'special';
}

/** Icon + colour for any component. */
export function componentIcon(c: ComponentDef, size = 14): HTMLElement {
  if (c.weapon) return icon(c.weapon.type, COLOR[c.weapon.type], size);
  const g = utilityGroup(c);
  return icon(g, UTILITY_GROUPS.find((x) => x.id === g)!.color, size);
}
export function componentColor(c: ComponentDef): string {
  if (c.weapon) return COLOR[c.weapon.type];
  return UTILITY_GROUPS.find((x) => x.id === utilityGroup(c))!.color;
}

const plus = (n: number): string => (n >= 0 ? `+${n}` : `−${Math.abs(n)}`);

/** Plain-English effects of a utility part, e.g. ["+30 shields"]. */
export function effectLines(c: ComponentDef): string[] {
  const e = c.effects;
  if (!e) return [];
  const out: string[] = [];
  if (e.pointDefence) out.push(`${plus(e.pointDefence)} point defence`);
  if (e.flak) out.push(`${plus(e.flak)} flak`);
  if (e.shields) out.push(`${plus(e.shields)} shields`);
  if (e.armour) out.push(`${plus(e.armour)} armour`);
  if (e.hull) out.push(`${plus(e.hull)} hull`);
  if (e.speed) out.push(`${plus(e.speed)} map speed`);
  if (e.tacticalSpeed) out.push(`${plus(e.tacticalSpeed)} battle speed`);
  if (e.evasion) out.push(`${plus(e.evasion)}% evasion`);
  if (e.sensorRange) out.push(`${plus(e.sensorRange)} sensor range`);
  if (e.repair) out.push(`repairs ${Math.round(e.repair * 100)}% per turn`);
  if (e.cloak) out.push('cloaks the ship');
  return out;
}

export const cooldownText = (cd: number): string => (cd <= 1 ? 'fires every turn' : `fires every ${cd} turns`);
