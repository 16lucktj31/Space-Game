/**
 * Coach mark presentation: one card (title, text, step counter, Next / Skip) with an arrow, a soft spotlight
 * ring around the thing being explained, and optional extra rings. Pure DOM — no game knowledge.
 *
 * Everything lives in #layer-tutorial, which is pointer-events:none; only the card itself takes the mouse,
 * so the player can always click the real game underneath.
 */
import { h, setChildren } from '../dom';

export interface Rect { x: number; y: number; w: number; h: number }
export type Side = 'right' | 'left' | 'bottom' | 'top';
export type Dock = 'center' | 'bottom' | 'top';

export interface CardView {
  title: string;
  body: Node[];
  /** shown instead of nothing when the real target is not on screen ("how to get there") */
  missing?: Node[] | null;
  /** "3 / 10", or null for one-off tips */
  counter: string | null;
  /** label of the Next button for information-only steps; null when the player has to do something */
  next: string | null;
  /** small "waiting for you" line for action steps */
  waiting?: string | null;
  /** show the "Skip tutorial" link */
  skippable: boolean;
  /** a one-off tip rather than a tutorial step (smaller, different badge) */
  tip?: boolean;
}

export interface Placement {
  /** what the arrow points at; null = no target, dock the card */
  target: Rect | null;
  round?: boolean;
  /** more rings, no arrow */
  extras?: Rect[];
  prefer?: Side[];
  dock?: Dock;
  /** rectangles the card should try not to cover (open panels, the End Turn button…) */
  avoid?: Rect[];
  /** things on the map the card should really not hide (e.g. the selected ship) */
  keep?: Rect[];
  /** show the `missing` text of the card */
  missing?: boolean;
  /** dim the whole screen a little (welcome / wrap-up cards) */
  veil?: boolean;
  /** called by the "Show me" link, when the target is off screen */
  showMe?: (() => void) | null;
}

export interface Coach {
  show(view: CardView): void;
  /** replace the "how to get there" help text */
  setMissing(nodes: Node[]): void;
  place(p: Placement): void;
  /** swap the card to a short success state ("Nice!") */
  celebrate(text: string): void;
  setVisible(on: boolean): void;
  readonly visible: boolean;
  destroy(): void;
}

const GAP = 20;
const MARGIN = 10;
const TOP = 60; // keep clear of the top bar
const RING_PAD = 6;

const overlap = (a: Rect, b: Rect): number =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function createCoach(layer: HTMLElement, on: { next(): void; skip(): void }): Coach {
  const veil = h('div', { class: 'tut-veil hidden' });
  const ring = h('div', { class: 'tut-ring hidden' });
  const extraRings: HTMLElement[] = [];

  const badge = h('span', { class: 'tut-badge', text: 'Guide' });
  const title = h('h3', { class: 'tut-title' });
  const counter = h('span', { class: 'tut-counter mono' });
  const body = h('div', { class: 'tut-body' });
  const missing = h('div', { class: 'tut-missing hidden' });
  const waiting = h('div', { class: 'tut-waiting' }, h('span', { class: 'tut-dot' }), h('span', { class: 'tut-waiting-text' }));
  const showMeBtn = h('button', { class: 'tut-link tut-showme hidden', type: 'button', onclick: () => showMe?.() }, 'Show me where');
  const skipBtn = h('button', { class: 'tut-link tut-skip', type: 'button', onclick: () => on.skip() }, 'Skip tutorial');
  const nextBtn = h('button', { class: 'btn btn-primary tut-next', type: 'button', onclick: () => { nextBtn.blur(); on.next(); } });
  const arrow = h('div', { class: 'tut-arrow' });
  const tickText = h('span');
  const tick = h('div', { class: 'tut-tick' },
    h('span', { class: 'tut-tick-mark', html: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>' }),
    tickText);
  const card = h('div', { class: 'panel tut-card hidden', attrs: { role: 'dialog', 'aria-live': 'polite', 'aria-label': 'Tutorial' } },
    arrow,
    h('div', { class: 'tut-head' }, badge, title, counter),
    body, missing, showMeBtn, waiting,
    h('div', { class: 'tut-foot' }, skipBtn, h('span', { class: 'grow' }), nextBtn),
    tick);
  // the card must never let a click fall through to the map, and must not start a map drag
  for (const ev of ['pointerdown', 'mousedown', 'contextmenu', 'wheel'] as const) {
    card.addEventListener(ev, (e) => { e.stopPropagation(); if (ev === 'contextmenu') e.preventDefault(); });
  }
  layer.append(veil, ring, card);

  let visible = false;
  let showMe: (() => void) | null = null;
  let lastKey = '';
  let cardW = 0;
  let cardH = 0;
  let measureAt = 0;

  function setRing(el: HTMLElement, r: Rect | null, round: boolean): void {
    if (!r) { el.classList.add('hidden'); return; }
    const pad = round ? 0 : RING_PAD;
    el.classList.remove('hidden');
    el.classList.toggle('round', round);
    el.style.left = `${Math.round(r.x - pad)}px`;
    el.style.top = `${Math.round(r.y - pad)}px`;
    el.style.width = `${Math.round(r.w + pad * 2)}px`;
    el.style.height = `${Math.round(r.h + pad * 2)}px`;
  }

  function measure(force: boolean): void {
    const now = performance.now();
    if (!force && now - measureAt < 250) return;
    measureAt = now;
    cardW = card.offsetWidth;
    cardH = card.offsetHeight;
  }

  const api: Coach = {
    get visible() { return visible; },

    show(view) {
      title.textContent = view.title;
      counter.textContent = view.counter ?? '';
      counter.classList.toggle('hidden', !view.counter);
      setChildren(body, view.body);
      setChildren(missing, view.missing ?? []);
      missing.classList.add('hidden');
      waiting.classList.toggle('hidden', !view.waiting);
      (waiting.lastChild as HTMLElement).textContent = view.waiting ?? '';
      nextBtn.classList.toggle('hidden', !view.next);
      nextBtn.textContent = view.next ?? '';
      skipBtn.classList.toggle('hidden', !view.skippable);
      card.classList.remove('done');
      card.classList.toggle('is-tip', !!view.tip);
      badge.textContent = view.tip ? 'Tip' : 'Guide';
      // restart the entrance animation
      card.classList.remove('pop'); void card.offsetWidth; card.classList.add('pop');
      lastKey = '';
      measureAt = 0;
    },

    setMissing(nodes) { setChildren(missing, nodes); measureAt = 0; lastKey = ''; },

    celebrate(text) {
      tickText.textContent = text;
      card.classList.add('done');
      ring.classList.add('hidden');
      for (const r of extraRings) r.classList.add('hidden');
      veil.classList.add('hidden');
      lastKey = '';
    },

    setVisible(onNow) {
      if (visible === onNow) return;
      visible = onNow;
      card.classList.toggle('hidden', !onNow);
      if (!onNow) {
        ring.classList.add('hidden'); veil.classList.add('hidden');
        for (const r of extraRings) r.classList.add('hidden');
      }
      lastKey = '';
      measureAt = 0;
    },

    place(p) {
      if (!visible) return;
      const celebrating = card.classList.contains('done');
      const W = window.innerWidth;
      const H = window.innerHeight;
      const showMissing = !!p.missing;
      if (missing.classList.contains('hidden') === showMissing) { missing.classList.toggle('hidden', !showMissing); measureAt = 0; }
      const wantShowMe = !!p.showMe && !celebrating;
      showMe = p.showMe ?? null;
      if (showMeBtn.classList.contains('hidden') === wantShowMe) { showMeBtn.classList.toggle('hidden', !wantShowMe); measureAt = 0; }
      measure(measureAt === 0);

      const t = p.target;
      const key = [W, H, cardW, cardH, celebrating, p.veil, p.dock, t ? `${Math.round(t.x)},${Math.round(t.y)},${Math.round(t.w)},${Math.round(t.h)}` : '-',
        (p.extras ?? []).map((r) => `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.w)}`).join(';'),
        (p.keep ?? []).map((r) => `${Math.round(r.x)},${Math.round(r.y)}`).join(';'),
        (p.avoid ?? []).map((r) => `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.w)},${Math.round(r.h)}`).join(';')].join('|');
      if (key === lastKey) return;
      lastKey = key;

      // rings
      if (!celebrating) {
        setRing(ring, t, !!p.round);
        ring.classList.toggle('spot', !p.veil);
        const extras = p.extras ?? [];
        while (extraRings.length < extras.length) {
          const el = h('div', { class: 'tut-ring tut-ring-extra hidden' });
          layer.insertBefore(el, card);
          extraRings.push(el);
        }
        extraRings.forEach((el, i) => setRing(el, extras[i] ?? null, false));
        veil.classList.toggle('hidden', !p.veil);
      }

      // card position
      const maxX = Math.max(MARGIN, W - cardW - MARGIN);
      const maxY = Math.max(TOP, H - cardH - MARGIN);
      let x: number;
      let y: number;
      let side: Side | null = null;
      if (!t) {
        x = (W - cardW) / 2;
        if (p.dock === 'center') y = Math.max(TOP + 20, (H - cardH) / 2 - 20);
        else if (p.dock === 'top') y = TOP + 14;
        else {
          // bottom-centre, above the fleet panel / toasts
          let floor = H - 138;
          for (const a of p.avoid ?? []) if (a.y > H * 0.5 && a.x < W / 2 + cardW / 2 && a.x + a.w > W / 2 - cardW / 2) floor = Math.min(floor, a.y - 14);
          y = floor - cardH;
        }
        x = clamp(x, MARGIN, maxX); y = clamp(y, TOP, maxY);
      } else {
        const pad = p.round ? 4 : RING_PAD + 2;
        const tr: Rect = { x: t.x - pad, y: t.y - pad, w: t.w + pad * 2, h: t.h + pad * 2 };
        const cx = t.x + t.w / 2;
        const cy = t.y + t.h / 2;
        const order: Side[] = [...(p.prefer ?? []), 'right', 'left', 'bottom', 'top'];
        let best = Infinity;
        x = MARGIN; y = TOP;
        order.forEach((s, i) => {
          if (order.indexOf(s) !== i) return;
          let px: number; let py: number;
          if (s === 'right') { px = tr.x + tr.w + GAP; py = cy - cardH / 2; }
          else if (s === 'left') { px = tr.x - GAP - cardW; py = cy - cardH / 2; }
          else if (s === 'bottom') { px = cx - cardW / 2; py = tr.y + tr.h + GAP; }
          else { px = cx - cardW / 2; py = tr.y - GAP - cardH; }
          const qx = clamp(px, MARGIN, maxX);
          const qy = clamp(py, TOP, maxY);
          const r: Rect = { x: qx, y: qy, w: cardW, h: cardH };
          let cost = i * 0.01;
          // sliding along the edge is fine, being pushed back onto the target is not
          cost += overlap(r, tr) * 10;
          if (s === 'right' || s === 'left') cost += Math.abs(qx - px) * 400; else cost += Math.abs(qy - py) * 400;
          for (const a of p.avoid ?? []) cost += overlap(r, a) / 40;
          for (const a of p.keep ?? []) cost += overlap(r, a) * 2;
          if (cost < best) { best = cost; x = qx; y = qy; side = s; }
        });
      }
      card.style.left = `${Math.round(x)}px`;
      card.style.top = `${Math.round(y)}px`;

      // arrow
      if (!t || !side || celebrating) { arrow.className = 'tut-arrow hidden'; return; }
      const s: Side = side;
      arrow.className = `tut-arrow on-${s}`;
      if (s === 'right' || s === 'left') {
        arrow.style.top = `${Math.round(clamp(t.y + t.h / 2 - y, 22, cardH - 22))}px`;
        arrow.style.left = '';
      } else {
        arrow.style.left = `${Math.round(clamp(t.x + t.w / 2 - x, 22, cardW - 22))}px`;
        arrow.style.top = '';
      }
    },

    destroy() {
      veil.remove(); ring.remove(); card.remove();
      for (const r of extraRings) r.remove();
      extraRings.length = 0;
      visible = false;
    },
  };
  return api;
}
