/**
 * INTERACTIVE TUTORIAL — walks a brand-new player through their first turns with coach marks.
 *
 *  - Runs when a game starts with state.tutorial.done === false. Progress (an index into STEPS) lives in
 *    state.tutorial.step, so it survives save / load. Finishing or skipping sets done = true.
 *  - It only ever watches: steps advance when the player really does the thing (hints, UI events, state).
 *  - It draws in ui.layers.tutorial (pointer-events:none); only the card itself takes the mouse.
 *  - After the last step a few one-off contextual tips may appear (remembered in state.ext.tutorial).
 *  - Everything (listeners, timers, the animation-frame loop) is torn down on ui 'game' false and when done.
 */
import './tutorial.css';
import { HUMAN, type Hex } from '../../core/types';
import type { UI } from '../app';
import { mapHexToScreen } from '../map';
import { createCoach, type Coach, type Placement, type Rect } from './coach';
import { shown, STEPS, TIPS, TOTAL, type Ctx, type Step, type TargetResult, type TargetSpec, type Tip } from './steps';

/** Saved next to the game: state.ext.tutorial */
interface TutorialExt {
  /** game turn on which the tutorial began */
  startTurn: number;
  /** contextual tips are enabled (the tutorial was finished, not skipped) */
  tipsOn: boolean;
  /** ids of tips already shown */
  tips: string[];
}

const CELEBRATE_MS = 950;
const POLL_MS = 400;
const TIP_MAX_MS = 30000;
const TOPBAR = 52;

/** Panels the card should keep off, and that can hide a map hex. */
const OBSTACLES = ['#colony-panel', '#fleet-panel', '.end-turn-wrap', '#minimap', '.victory-pop', '#notifications'];

export function initTutorial(ui: UI): void {
  let stop: (() => void) | null = null;
  ui.on('game', (running) => {
    stop?.();
    stop = null;
    if (running && ui.state) stop = startSession(ui);
  });
}

function extOf(ui: UI): TutorialExt {
  const g = ui.game;
  let e = g.ext.tutorial as TutorialExt | undefined;
  if (!e || typeof e !== 'object') { e = { startTurn: g.turn, tipsOn: false, tips: [] }; g.ext.tutorial = e; }
  if (!Array.isArray(e.tips)) e.tips = [];
  if (typeof e.startTurn !== 'number') e.startTurn = g.turn;
  return e;
}

/** Start watching the current game. Returns the clean-up function, or null when there is nothing to do. */
function startSession(ui: UI): (() => void) | null {
  const g0 = ui.state;
  if (!g0 || !g0.tutorial) return null;
  const savedExt = g0.ext?.tutorial as TutorialExt | undefined;
  const tipsLeft = (): boolean => { const e = ui.state?.ext.tutorial as TutorialExt | undefined; return !!e && e.tipsOn && TIPS.some((t) => !e.tips.includes(t.id)); };
  if (g0.tutorial.done && !(savedExt && tipsLeft())) return null;

  let alive = true;
  let raf = 0;
  let timer = 0;
  let lastPoll = 0;
  const offs: (() => void)[] = [];

  let mode: 'steps' | 'tips' = g0.tutorial.done ? 'tips' : 'steps';
  let index = -1;
  let step: Step | null = null;
  let celebrating = false;
  /** the current action step was already done on arrival and is shown as plain information instead */
  let asInfo = false;
  let mem: Record<string, unknown> = {};
  /** which "how to get there" text the card currently shows ('' = none) */
  let missingWhy = '';
  let tip: Tip | null = null;
  let tipSince = 0;

  const coach: Coach = createCoach(ui.layers.tutorial, {
    next: () => {
      if (!alive) return;
      ui.audio.play('click');
      if (mode === 'tips') { closeTip(); return; }
      if (step && (step.next || asInfo) && !celebrating) goto(index + 1);
    },
    skip: () => {
      if (!alive || !ui.state) return;
      ui.audio.play('click');
      ui.state.tutorial.done = true;
      extOf(ui).tipsOn = false;
      ui.toast('You can replay the tutorial by starting a new game with the tutorial box ticked.');
      end();
    },
  });

  // ───────────────────────────── geometry ─────────────────────────────
  const rectOf = (el: Element): Rect => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
  let obstacleCache: Rect[] = [];
  let obstacleAt = -1;
  const obstacleRects = (): Rect[] => {
    const now = performance.now();
    if (now - obstacleAt < 30) return obstacleCache; // measured once per frame, used many times
    obstacleAt = now;
    const out: Rect[] = [];
    obstacleCache = out;
    for (const sel of OBSTACLES) { const el = shown(sel); if (el) out.push(rectOf(el)); }
    return out;
  };
  const inside = (r: Rect, x: number, y: number, pad = 0): boolean => x >= r.x - pad && x <= r.x + r.w + pad && y >= r.y - pad && y <= r.y + r.h + pad;

  /** Radius (CSS px) of one map hex at the current zoom. */
  function hexRadius(hex: Hex): number {
    const a = mapHexToScreen(hex);
    const b = mapHexToScreen({ q: hex.q + 1, r: hex.r });
    return a && b ? Math.max(14, Math.hypot(b.x - a.x, b.y - a.y) * 0.56) : 30;
  }
  function hexInView(hex: Hex): boolean {
    const pt = mapHexToScreen(hex);
    if (!pt) return false;
    const rad = hexRadius(hex);
    if (pt.x < rad + 4 || pt.x > window.innerWidth - rad - 4 || pt.y < TOPBAR + rad + 4 || pt.y > window.innerHeight - rad - 4) return false;
    for (const o of obstacleRects()) if (inside(o, pt.x, pt.y, rad * 0.6)) return false;
    return true;
  }

  function context(): Ctx | null {
    const g = ui.state;
    if (!g) return null;
    const me = g.players[HUMAN];
    if (!me) return null;
    const cap = me.capitalSystemId ? g.systems[me.capitalSystemId] : null;
    return { ui, g, me, capital: cap && cap.owner === HUMAN ? cap : null, mem, hexInView, startTurn: extOf(ui).startTurn };
  }

  /** Turn a step/tip target into screen rectangles for the coach. */
  function resolve(res: TargetResult | undefined, base: Placement): Placement {
    const out: Placement = { ...base, target: null, missing: !!res?.missing, showMe: null };
    const spec: TargetSpec | null = res?.t ?? null;
    const avoid = obstacleRects();
    if (!spec) { out.avoid = avoid; return out; }
    if ('hex' in spec) {
      const pt = mapHexToScreen(spec.hex);
      if (pt && hexInView(spec.hex)) {
        const rad = hexRadius(spec.hex);
        out.target = { x: pt.x - rad, y: pt.y - rad, w: rad * 2, h: rad * 2 };
        out.round = true;
      } else {
        const hex = spec.hex;
        out.showMe = () => { ui.audio.play('click'); ui.focusHex(hex); };
      }
      out.avoid = avoid;
      return out;
    }
    if (!spec.el.isConnected) { out.avoid = avoid; return out; }
    let r = rectOf(spec.el);
    if (spec.clip && spec.clip.isConnected) {
      const c = rectOf(spec.clip);
      const x0 = Math.max(r.x, c.x); const y0 = Math.max(r.y, c.y);
      const x1 = Math.min(r.x + r.w, c.x + c.w); const y1 = Math.min(r.y + r.h, c.y + c.h);
      r = x1 - x0 > 12 && y1 - y0 > 12 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : c; // scrolled out of sight: ring the list instead
    }
    out.target = r;
    out.round = false;
    // do not treat the panel that holds the target as something to avoid… but do avoid covering the rest of it
    out.avoid = avoid;
    return out;
  }

  // ───────────────────────────── visibility ─────────────────────────────
  function canShow(): boolean {
    const g = ui.state;
    if (!alive || !g || g.winner || g.phase === 'gameover') return false;
    if (document.querySelector('.hud-modal-veil, .sc-modal-backdrop')) return false;
    if (mode === 'tips') return !!tip && ui.screen === null && !ui.busy && g.phase === 'player';
    if (!step) return false;
    if (ui.screen !== null && ui.screen !== step.screen) return false;
    if (g.phase === 'battles') return false;
    return true;
  }

  // ───────────────────────────── step flow ─────────────────────────────
  function render(): void {
    const c = context();
    if (!c || !step) return;
    coach.show({
      title: step.title,
      body: step.body(c),
      missing: null,
      counter: `${step.n} / ${TOTAL}`,
      next: step.next ?? (asInfo ? 'Next' : null),
      waiting: step.next || asInfo ? null : step.waiting ?? null,
      skippable: index < STEPS.length - 1,
    });
  }

  /** Enter step i, silently passing over steps that are already done or impossible. */
  function goto(i: number): void {
    if (!alive) return;
    const g = ui.state;
    if (!g) return;
    celebrating = false;
    let guard = 0;
    while (guard++ < STEPS.length * 3) {
      if (i >= STEPS.length) { finish(); return; }
      if (i < 0) i = 0;
      mem = {};
      asInfo = false;
      missingWhy = '';
      index = i;
      step = STEPS[i];
      const c = context();
      if (!c) return;
      const backTo = step.back?.(c);
      if (backTo) { const j = STEPS.findIndex((s) => s.id === backTo); if (j >= 0 && j !== i) { i = j; continue; } }
      if (step.skip?.(c)) { i += 1; continue; }
      if (!step.next && step.done?.(c)) {
        if (!step.doneAsInfo) { i += 1; continue; }
        asInfo = true;
        mem.info = true;
      }
      break;
    }
    g.tutorial.step = index;
    const c = context();
    if (c && step) { try { step.enter?.(c); } catch (err) { console.error('tutorial step enter failed', err); } }
    render();
    tick();
  }

  function complete(): void {
    if (!alive || celebrating || !step || !ui.state) return;
    const praise = step.praise;
    // remember the progress right away, so a save during the little celebration resumes on the next step
    ui.state.tutorial.step = Math.min(index + 1, STEPS.length - 1);
    if (!praise || !coach.visible) { goto(index + 1); return; }
    celebrating = true;
    ui.audio.play('notify');
    coach.celebrate(praise);
    const from = index;
    timer = window.setTimeout(() => { timer = 0; if (alive && index === from) goto(from + 1); }, CELEBRATE_MS);
  }

  /** Has the player done the current step? Has it become impossible? Called on every relevant event and on a slow poll. */
  function evaluate(): void {
    if (!alive || mode !== 'steps' || celebrating || !step) return;
    const g = ui.state;
    if (!g) return;
    if (g.winner || g.phase === 'gameover') { g.tutorial.done = true; end(); return; }
    const c = context();
    if (!c) return;
    try {
      const backTo = step.back?.(c);
      if (backTo) { const j = STEPS.findIndex((s) => s.id === backTo); if (j >= 0 && j !== index) { goto(j); return; } }
      if (step.skip?.(c)) { goto(index + 1); return; }
      if (!step.next && !asInfo && step.done?.(c)) complete();
    } catch (err) {
      console.error('tutorial step check failed', err);
    }
  }

  function finish(): void {
    const g = ui.state;
    if (g) {
      g.tutorial.done = true;
      g.tutorial.step = STEPS.length;
      extOf(ui).tipsOn = true;
    }
    step = null;
    ui.audio.play('notify');
    ui.toast('You’re on your own, Commander — good luck!', 'good');
    coach.setVisible(false);
    mode = 'tips';
    if (!tipsLeft()) end();
  }

  // ───────────────────────────── tips ─────────────────────────────
  function pickTip(): void {
    const g = ui.state;
    if (!g || tip || ui.screen !== null || ui.busy || g.phase !== 'player') return;
    const c = context();
    if (!c) return;
    const e = extOf(ui);
    for (const t of TIPS) {
      if (e.tips.includes(t.id)) continue;
      let on = false;
      try { on = t.when(c); } catch { on = false; }
      if (!on) continue;
      tip = t;
      tipSince = performance.now();
      e.tips.push(t.id);
      coach.show({ title: t.title, body: t.body(c), counter: null, next: 'Got it', skippable: false, tip: true });
      ui.audio.play('notify');
      return;
    }
  }
  function closeTip(): void {
    tip = null;
    coach.setVisible(false);
    if (!tipsLeft()) end();
  }
  function evaluateTips(): void {
    if (!alive || mode !== 'tips') return;
    const g = ui.state;
    if (!g) return;
    if (g.winner || g.phase === 'gameover') { end(); return; }
    if (tip) {
      const c = context();
      let on = false;
      try { on = !!c && tip.when(c); } catch { on = false; }
      if (!on || performance.now() - tipSince > TIP_MAX_MS) closeTip();
      return;
    }
    pickTip();
  }

  // ───────────────────────────── frame loop ─────────────────────────────
  function tick(): void {
    if (!alive) return;
    const now = performance.now();
    if (now - lastPoll > POLL_MS) {
      lastPoll = now;
      if (mode === 'steps') evaluate(); else evaluateTips();
      if (!alive) return;
    }
    const vis = canShow();
    coach.setVisible(vis);
    if (!vis) return;
    const c = context();
    if (!c) return;
    try {
      if (mode === 'steps' && step) {
        const base: Placement = { target: null, prefer: step.prefer, dock: step.dock ?? 'bottom', veil: step.veil };
        const res = step.target?.(c);
        const why = res?.missing ? (typeof res.missing === 'string' ? res.missing : 'missing') : '';
        if (why !== missingWhy) { missingWhy = why; coach.setMissing(why && step.missing ? step.missing(c, why) : []); }
        const pl = resolve(res, base);
        pl.missing = !!why && !!step.missing;
        pl.extras = step.extras ? step.extras(c).map(rectOf) : [];
        if (step.keep) {
          pl.keep = [];
          for (const hex of step.keep(c)) {
            const pt = mapHexToScreen(hex);
            const rad = hexRadius(hex) * 1.2;
            if (pt) pl.keep.push({ x: pt.x - rad, y: pt.y - rad, w: rad * 2, h: rad * 2 });
          }
        }
        coach.place(pl);
      } else if (mode === 'tips' && tip) {
        coach.place(resolve(tip.target(c), { target: null, prefer: tip.prefer, dock: 'bottom' }));
      }
    } catch (err) {
      console.error('tutorial placement failed', err);
    }
  }
  function frame(): void {
    raf = alive ? requestAnimationFrame(frame) : 0;
    tick();
  }

  function end(): void {
    if (!alive) return;
    alive = false;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    if (timer) clearTimeout(timer);
    timer = 0;
    for (const off of offs) off();
    offs.length = 0;
    window.removeEventListener('resize', onResize);
    coach.destroy();
  }

  // ───────────────────────────── wiring ─────────────────────────────
  const check = (): void => { if (mode === 'steps') evaluate(); else evaluateTips(); };
  const onResize = (): void => tick();
  offs.push(ui.on('hint', (name) => {
    if (!alive || mode !== 'steps' || celebrating || asInfo || !step || !step.hints?.includes(name)) return;
    // a hint is a strong "they did it" signal, but steps with a state check still decide for themselves
    if (step.done) evaluate(); else complete();
  }));
  offs.push(ui.on('state', check));
  offs.push(ui.on('selection', check));
  offs.push(ui.on('screen', () => { check(); tick(); }));
  offs.push(ui.on('turn', check));
  offs.push(ui.on('busy', check));
  window.addEventListener('resize', onResize);

  if (mode === 'steps') {
    extOf(ui);
    const saved = Number.isFinite(g0.tutorial.step) ? Math.floor(g0.tutorial.step) : 0;
    goto(Math.max(0, Math.min(STEPS.length - 1, saved)));
  }
  if (alive) raf = requestAnimationFrame(frame);
  return end;
}
