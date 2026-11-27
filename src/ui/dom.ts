/** Tiny DOM helpers shared by all UI modules (lead-owned). */

type Child = Node | string | number | null | undefined | false | Child[];
type Props = {
  class?: string;
  id?: string;
  text?: string;
  html?: string;
  title?: string;
  style?: Partial<CSSStyleDeclaration> | string;
  dataset?: Record<string, string | number>;
  attrs?: Record<string, string | number | boolean>;
  disabled?: boolean;
  [onEvent: `on${string}`]: ((ev: any) => void) | undefined;
} & Record<string, unknown>;

/** Create an element: h('button', { class: 'btn', onclick: fn }, 'Label') */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props | null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = String(v);
      else if (k === 'text') el.textContent = String(v);
      else if (k === 'html') el.innerHTML = String(v);
      else if (k === 'style') {
        if (typeof v === 'string') el.setAttribute('style', v);
        else Object.assign(el.style, v);
      } else if (k === 'dataset') {
        for (const [dk, dv] of Object.entries(v as object)) el.dataset[dk] = String(dv);
      } else if (k === 'attrs') {
        for (const [ak, av] of Object.entries(v as object)) if (av !== false) el.setAttribute(ak, av === true ? '' : String(av));
      } else if (k.startsWith('on') && typeof v === 'function') {
        el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
      } else if (k === 'disabled') {
        (el as any).disabled = !!v;
      } else if (k in el) {
        (el as any)[k] = v;
      } else {
        el.setAttribute(k, String(v));
      }
    }
  }
  append(el, children);
  return el;
}

export function append(parent: Node, children: Child): void {
  if (children === null || children === undefined || children === false) return;
  if (Array.isArray(children)) { for (const c of children) append(parent, c); return; }
  parent.appendChild(children instanceof Node ? children : document.createTextNode(String(children)));
}

export function clear(el: Element): void { while (el.firstChild) el.removeChild(el.firstChild); }

/** Replace all children of el. */
export function setChildren(el: Element, ...children: Child[]): void { clear(el); append(el, children); }

/** 1234.5 → "1,235"; keeps one decimal for small non-integers. */
export function fmt(n: number): string {
  if (!isFinite(n)) return '∞';
  if (Math.abs(n) < 100 && Math.round(n) !== n) return n.toFixed(1);
  return Math.round(n).toLocaleString('en-GB');
}
export const signed = (n: number): string => (n >= 0 ? '+' : '−') + fmt(Math.abs(n));

/** Shared glyphs so every screen shows resources the same way. */
export const ICON = {
  credits: '◈', production: '⚙', research: '⚛', hull: '▰', armour: '⛨', shields: '◎', speed: '➤', sensor: '◉',
  upkeep: '↻', cost: '⚒', turn: '⏱', war: '⚔', peace: '☮', pact: '✦', warning: '⚠',
} as const;

/** CSS colour used for each resource / weapon type across the UI. */
export const COLOR = {
  credits: '#ffd166', production: '#ff9f5a', research: '#6ee7ff',
  laser: '#ff5e7a', railgun: '#ffc857', missile: '#ff9f5a', fighter: '#7dffb0',
  shields: '#5ec8ff', armour: '#c9b38a', hull: '#8fe38f',
} as const;
