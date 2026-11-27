/** Small helpers shared by the HUD files: tooltips, confirm dialogs, buttons, icons, smart re-rendering. */
import type { Sfx } from '../../audio';
import type { GameState, Id } from '../../core/types';
import type { UI } from '../app';
import { fmt, h } from '../dom';

// ───────────────────────────── icons (inline SVG so they never depend on a font) ─────────────────────────────
const svg = (body: string, vb = 24): string =>
  `<svg viewBox="0 0 ${vb} ${vb}" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const SVG = {
  logo: svg('<path d="M12 2l8.66 5v10L12 22l-8.66-5V7z"/><circle cx="12" cy="12" r="2.4" fill="currentColor" stroke="none"/><path d="M4.5 16.2c4-5.6 11-9 15.2-8.2" opacity=".75"/>'),
  research: svg('<path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4a2 2 0 0 0 1.8-3l-5-9V3"/><path d="M7.5 15h9"/>'),
  designer: svg('<path d="M12 2c3 3 4.5 7 4.5 11l2.5 3v3l-4-1.5h-6L5 19v-3l2.5-3C7.5 9 9 5 12 2z"/><circle cx="12" cy="10" r="1.6"/><path d="M10.5 20.5 12 22l1.5-1.5"/>'),
  diplomacy: svg('<path d="M4 5h11a3 3 0 0 1 3 3v4a3 3 0 0 1-3 3H10l-4 4v-4H4z"/><path d="M8 9h6M8 12h4"/>'),
  victory: svg('<path d="M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M7 6H4a3 3 0 0 0 3 4M17 6h3a3 3 0 0 1-3 4M12 14v4M8 21h8M9 18h6"/>'),
  soundOn: svg('<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/>'),
  soundOff: svg('<path d="M4 9v6h4l5 4V5L8 9z"/><path d="m17 9 5 6M22 9l-5 6"/>'),
  menu: svg('<path d="M4 6h16M4 12h16M4 18h16"/>'),
  close: svg('<path d="M6 6l12 12M18 6 6 18"/>'),
  up: svg('<path d="m6 14 6-6 6 6"/>'),
  down: svg('<path d="m6 10 6 6 6-6"/>'),
  dice: svg('<rect x="4" y="4" width="16" height="16" rx="3"/><circle cx="9" cy="9" r="1.1" fill="currentColor"/><circle cx="15" cy="15" r="1.1" fill="currentColor"/><circle cx="15" cy="9" r="1.1" fill="currentColor"/><circle cx="9" cy="15" r="1.1" fill="currentColor"/><circle cx="12" cy="12" r="1.1" fill="currentColor"/>'),
  log: svg('<path d="M5 4h14v16H5z"/><path d="M8 8h8M8 12h8M8 16h5"/>'),
  ship: svg('<path d="M12 3l4 9-1 6h-6l-1-6z"/><path d="M8 13l-4 4M16 13l4 4M10 21h4"/>'),
  building: svg('<path d="M4 20V9l5-3v14M9 20V4l11 5v11M3 20h18"/><path d="M13 12h3M13 16h3"/>'),
  project: svg('<circle cx="12" cy="12" r="3.2"/><circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v3M12 17.5v3M3.5 12h3M17.5 12h3"/>'),
  flag: svg('<path d="M6 21V4M6 5h11l-2.5 3.5L17 12H6"/>'),
  merge: svg('<path d="M6 4v5a6 6 0 0 0 6 6v5M18 4v5a6 6 0 0 1-6 6"/><path d="m9 18 3 3 3-3"/>'),
  split: svg('<path d="M12 21v-6a6 6 0 0 0-6-6V4M12 15a6 6 0 0 1 6-6V4"/><path d="m3 7 3-3 3 3M15 7l3-3 3 3"/>'),
  shield: svg('<path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z"/>'),
  save: svg('<path d="M5 4h11l3 3v13H5z"/><path d="M8 4v5h7V4M8 20v-6h8v6"/>'),
  help: svg('<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.6 2.2c-.8.5-1.1 1-1.1 2"/><circle cx="12" cy="17" r=".6" fill="currentColor"/>'),
  play: svg('<path d="M7 4.5v15l12-7.5z"/>'),
  exit: svg('<path d="M14 4h5v16h-5M10 8l-4 4 4 4M6 12h9"/>'),
  download: svg('<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>'),
  upload: svg('<path d="M12 16V5M7 9l5-5 5 5M5 20h14"/>'),
  trash: svg('<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10 11v6M14 11v6"/>'),
  pencil: svg('<path d="M4 20l1-4L16 5l3 3L8 19z"/>'),
  check: svg('<path d="m5 12 5 5 9-10"/>'),
  eye: svg('<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.6"/>'),
  swords: svg('<path d="M4 4l10 10M4 4v3M4 4h3M20 4 10 14M20 4v3M20 4h-3M6 16l2 2M18 16l-2 2M5 20l2-2M19 20l-2-2"/>'),
  star: svg('<path d="M12 3l2.7 5.8 6.3.7-4.7 4.3 1.3 6.2L12 16.9 6.4 20l1.3-6.2L3 9.5l6.3-.7z" fill="currentColor"/>'),
  planet: svg('<circle cx="12" cy="12" r="6"/><path d="M3 15c3 2 15-4 18-6" opacity=".8"/>'),
  alert: svg('<path d="M12 4 2.5 20h19z"/><path d="M12 10v4.5"/><circle cx="12" cy="17.2" r=".6" fill="currentColor"/>'),
  coin: svg('<path d="M12 3l8 9-8 9-8-9z"/><path d="M12 8l3.5 4-3.5 4-3.5-4z"/>'),
  bolt: svg('<path d="M13 3 5 13.5h6L10 21l8-10.5h-6z"/>'),
  blackhole: svg('<circle cx="12" cy="12" r="3.5" fill="currentColor"/><path d="M3 12c2-6 16-6 18 0M21 12c-2 6-16 6-18 0"/>'),
  skull: svg('<path d="M6 14a7 7 0 1 1 12 0v3H6z"/><circle cx="9.5" cy="11" r="1.2" fill="currentColor"/><circle cx="14.5" cy="11" r="1.2" fill="currentColor"/><path d="M10 17v3M14 17v3"/>'),
  info: svg('<circle cx="12" cy="12" r="9"/><path d="M12 11v6"/><circle cx="12" cy="7.6" r=".7" fill="currentColor"/>'),
  anchor: svg('<circle cx="12" cy="5" r="2"/><path d="M12 7v13M5 13a7 7 0 0 0 14 0M8 11h8"/>'),
  copy: svg('<rect x="8" y="8" width="11" height="11" rx="2"/><path d="M5 15V6a1 1 0 0 1 1-1h9"/>'),
} as const;
export type SvgName = keyof typeof SVG;

export const icon = (name: SvgName, cls = ''): HTMLElement => h('span', { class: `ico ${cls}`, html: SVG[name] });
export const kbd = (key: string): HTMLElement => h('span', { class: 'kbd', text: key });

// ───────────────────────────── buttons ─────────────────────────────
export interface BtnOpts {
  class?: string;
  id?: string;
  tip?: TipContent;
  disabled?: boolean;
  /** sound to play on click ('click' by default, null for none — e.g. when the handler plays its own) */
  sfx?: Sfx | null;
}

/** A themed button that plays the click sound. */
export function btn(ui: UI, label: string | Node | (string | Node | null | false)[], onClick: (ev: MouseEvent) => void, opts: BtnOpts = {}): HTMLButtonElement {
  const b = h('button', { class: `btn ${opts.class ?? ''}`, id: opts.id, type: 'button', disabled: opts.disabled }, label as any);
  b.addEventListener('click', (ev) => {
    if (opts.sfx !== null) ui.audio.play(opts.sfx ?? 'click');
    onClick(ev);
  });
  if (opts.tip) tip(b, opts.tip);
  return b;
}

/** Refuse an action: error sound + a toast saying why. */
export function refuse(ui: UI, why: string): void {
  ui.audio.play('error');
  ui.toast(why, 'bad');
}

// ───────────────────────────── tooltips ─────────────────────────────
export type TipContent = string | (() => Node | string | null);
const tips = new WeakMap<Element, TipContent>();
let tipEl: HTMLElement | null = null;
let tipTarget: Element | null = null;

/** Attach a tooltip (plain text or a function building rich content) to an element. */
export function tip<T extends Element>(el: T, content: TipContent): T {
  tips.set(el, content);
  el.setAttribute('data-tip', '');
  return el;
}

/** Rich tooltip body: a title, optional lines. */
export function tipBox(title: string, ...lines: (Node | string | null | false | undefined)[]): HTMLElement {
  return h('div', { class: 'tipbox' }, h('h4', { text: title }), lines.filter(Boolean).map((l) => (typeof l === 'string' ? h('div', { text: l }) : (l as Node))));
}
/** A "label ........ value" row for tooltips. */
export const tipRow = (label: string, value: string | Node, cls = ''): HTMLElement =>
  h('div', { class: 'tiprow' }, h('span', { class: 'dim', text: label }), h('span', { class: `mono ${cls}` }, value));

export function hideTip(): void {
  tipTarget = null;
  if (tipEl) tipEl.style.display = 'none';
}

function showTip(target: Element): void {
  const content = tips.get(target);
  if (!content) return;
  const body = typeof content === 'function' ? content() : content;
  if (body === null || body === '') return;
  if (!tipEl) { tipEl = h('div', { class: 'tooltip hud-tooltip' }); document.body.appendChild(tipEl); }
  tipEl.replaceChildren(typeof body === 'string' ? document.createTextNode(body) : body);
  tipEl.style.display = 'block';
  tipTarget = target;
  // place below the element if there is room, otherwise above; keep inside the window
  const r = target.getBoundingClientRect();
  const tw = tipEl.offsetWidth;
  const th = tipEl.offsetHeight;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let x = r.left + r.width / 2 - tw / 2;
  let y = r.bottom + 8;
  // rich tooltips for things inside a side panel open beside the panel so they never cover it
  const side = typeof content === 'function' ? target.closest('#colony-panel') : null;
  const sr = side?.getBoundingClientRect();
  if (sr && sr.left - tw - 10 >= 6) {
    x = sr.left - tw - 10;
    y = Math.max(6, Math.min(vh - th - 6, r.top - 6));
  } else {
    if (y + th > vh - 6) y = r.top - th - 8;
    if (y < 6) { // neither above nor below fits: go beside it
      y = Math.max(6, Math.min(vh - th - 6, r.top));
      x = r.left - tw - 10;
      if (x < 6) x = r.right + 10;
    }
  }
  x = Math.max(6, Math.min(vw - tw - 6, x));
  tipEl.style.left = `${Math.round(x)}px`;
  tipEl.style.top = `${Math.round(y)}px`;
}

let tipsInstalled = false;
export function installTooltips(): void {
  if (tipsInstalled) return;
  tipsInstalled = true;
  document.addEventListener('mouseover', (ev) => {
    const t = (ev.target as Element | null)?.closest?.('[data-tip]') ?? null;
    if (t === tipTarget) return;
    if (t) showTip(t); else hideTip();
  });
  document.addEventListener('mousemove', () => { if (tipTarget && !tipTarget.isConnected) hideTip(); });
  document.addEventListener('mousedown', hideTip, true);
  document.addEventListener('keydown', hideTip, true);
  window.addEventListener('blur', hideTip);
}

// ───────────────────────────── modal dialogs ─────────────────────────────
let modalOpen = 0;
export const isModalOpen = (): boolean => modalOpen > 0;

export interface ConfirmOpts { title: string; text: string | Node; confirm?: string; cancel?: string; danger?: boolean }

/** A small in-game confirm box. Enter = yes, Esc = no. */
export function confirmDialog(ui: UI, opts: ConfirmOpts): Promise<boolean> {
  return new Promise((resolve) => {
    modalOpen++;
    ui.audio.play('open');
    const done = (answer: boolean) => {
      modalOpen--;
      window.removeEventListener('keydown', onKey, true);
      veil.remove();
      ui.audio.play(answer ? 'click' : 'close');
      resolve(answer);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') { ev.preventDefault(); ev.stopImmediatePropagation(); done(false); }
      else if (ev.key === 'Enter') { ev.preventDefault(); ev.stopImmediatePropagation(); done(true); }
      else ev.stopImmediatePropagation();
    };
    const yes = h('button', { class: `btn ${opts.danger ? 'btn-danger' : 'btn-primary'}`, type: 'button', onclick: () => done(true) }, opts.confirm ?? 'OK', ' ', kbd('Enter'));
    const no = h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => done(false) }, opts.cancel ?? 'Cancel', ' ', kbd('Esc'));
    const veil = h('div', { class: 'hud-modal-veil', onmousedown: (ev: MouseEvent) => { if (ev.target === veil) done(false); } },
      h('div', { class: 'panel hud-modal', attrs: { role: 'dialog', 'aria-modal': 'true' } },
        h('div', { class: 'panel-title' }, opts.title),
        h('div', { class: 'panel-body' },
          h('div', { class: 'hud-modal-text' }, opts.text),
          h('div', { class: 'hud-modal-actions' }, no, yes))));
    document.body.appendChild(veil);
    window.addEventListener('keydown', onKey, true);
    yes.focus();
  });
}

// ───────────────────────────── smart re-rendering ─────────────────────────────
/**
 * Rebuild `root` only when `signature()` changes. Keeps the scroll position of every element marked
 * with data-scroll="key", and waits for the mouse button to be released if the user is mid-click on it.
 */
export function smartRender(root: HTMLElement, signature: () => string, build: () => (Node | null | false | undefined)[] | Node | null): { update(force?: boolean): void } {
  let lastSig: string | null = null;
  let mouseDown = false;
  let pending = false;
  root.addEventListener('mousedown', () => { mouseDown = true; });
  window.addEventListener('mouseup', () => {
    if (!mouseDown) return;
    mouseDown = false;
    // let the click handler run first, then catch up
    if (pending) setTimeout(() => { if (pending) { pending = false; api.update(); } }, 0);
  });
  const api = {
    update(force = false): void {
      const sig = signature();
      if (!force && sig === lastSig) return;
      if (mouseDown && !force) { pending = true; return; }
      pending = false;
      lastSig = sig;
      const scroll: Record<string, number> = {};
      root.querySelectorAll<HTMLElement>('[data-scroll]').forEach((el) => { scroll[el.dataset.scroll!] = el.scrollTop; });
      const active = document.activeElement as HTMLElement | null;
      const focusKey = active && root.contains(active) ? active.dataset.focus : undefined;
      const out = build();
      const nodes = (Array.isArray(out) ? out : [out]).filter(Boolean) as Node[];
      root.replaceChildren(...nodes);
      root.querySelectorAll<HTMLElement>('[data-scroll]').forEach((el) => {
        const top = scroll[el.dataset.scroll!];
        if (top) el.scrollTop = top;
      });
      if (focusKey) root.querySelector<HTMLElement>(`[data-focus="${focusKey}"]`)?.focus();
    },
  };
  return api;
}

// ───────────────────────────── number tick-up ─────────────────────────────
/** Keeps a number on screen; when it changes the digits count up/down and the element flashes. */
export function ticker(el: HTMLElement, format: (n: number) => string = fmt): { set(n: number, instant?: boolean): void } {
  let shown: number | null = null;
  let target = 0;
  let raf = 0;
  return {
    set(n: number, instant = false): void {
      if (shown === null || instant || !isFinite(n)) {
        cancelAnimationFrame(raf);
        shown = target = n;
        el.textContent = format(n);
        return;
      }
      if (n === target) return;
      const from = shown;
      target = n;
      const start = performance.now();
      const dur = 550;
      el.classList.remove('tick-up', 'tick-down');
      void el.offsetWidth;
      el.classList.add(n > from ? 'tick-up' : 'tick-down');
      cancelAnimationFrame(raf);
      const step = (now: number) => {
        const t = Math.min(1, (now - start) / dur);
        const e = 1 - Math.pow(1 - t, 3);
        shown = from + (target - from) * e;
        el.textContent = format(t >= 1 ? target : Math.round(shown));
        if (t < 1) raf = requestAnimationFrame(step); else shown = target;
      };
      raf = requestAnimationFrame(step);
    },
  };
}

// ───────────────────────────── misc ─────────────────────────────
export const turnsText = (n: number): string => (!isFinite(n) ? 'never' : n <= 1 ? '1 turn' : `${fmt(n)} turns`);
export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
export const cap = (s: string): string => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** HUD-private saved data (state.ext.hud): dismissed notifications and fleets told to hold position. */
export interface HudExt { dismissed: Id[]; hold: Id[] }
export function hudExt(state: GameState): HudExt {
  let e = state.ext.hud as HudExt | undefined;
  if (!e || typeof e !== 'object') { e = { dismissed: [], hold: [] }; state.ext.hud = e; }
  if (!Array.isArray(e.dismissed)) e.dismissed = [];
  if (!Array.isArray(e.hold)) e.hold = [];
  return e;
}

/** A labelled progress bar (0..1). */
export function progressBar(frac: number, cls = ''): HTMLElement {
  const pct = Math.max(0, Math.min(1, isFinite(frac) ? frac : 0)) * 100;
  return h('div', { class: `progress ${cls}` }, h('span', { style: `width:${pct.toFixed(1)}%` }));
}
