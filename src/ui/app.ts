/**
 * UI SHELL (lead-owned). Every UI module receives the `UI` object and plugs into it.
 *
 * Page layers (created here, back to front):
 *   #layer-map      the galaxy map canvas lives here            (map module)
 *   #layer-hud      top bar, side panels, minimap, notifications (hud module) — pointer-events:none container,
 *                   children that need the mouse set pointer-events:auto (class "hud-el" does this)
 *   #layer-overlay  full-screen screens: menu, research, designer, diplomacy, battle, saves, victory, help
 *   #layer-tutorial tutorial highlights / coach marks
 *   #layer-toast    transient toasts
 *
 * Stable element ids other modules (tutorial!) rely on — HUD/map agents must create them:
 *   #topbar  #res-credits  #res-production  #res-research  #turn-counter  #btn-end-turn
 *   #btn-research  #btn-designer  #btn-diplomacy  #btn-menu  #btn-mute  #minimap
 *   #fleet-panel  #colony-panel  #notifications  #map-canvas
 *
 * State changes: call a core function (it mutates ui.game), then call ui.refresh().
 * Everything that draws from state listens to ui.on('state', …) and re-renders.
 */
import { createAudio, type AudioApi } from '../audio';
import type { GameState, Hex, Id } from '../core/types';
import { createActions, type Actions } from './actions';
import { h } from './dom';

export type ScreenName = 'menu' | 'research' | 'designer' | 'diplomacy' | 'battle' | 'saves' | 'victory' | 'help';

export interface Screen {
  /** Build the screen inside `root` (an empty full-size div). */
  mount(root: HTMLElement, params: any): void;
  /** Clean up timers/listeners. The root is removed for you. */
  unmount?(): void;
  /** Called on every ui.refresh() while the screen is open. */
  onStateChange?(): void;
  /** Return false to block closing via Esc / closeScreen (e.g. mid-battle). */
  canClose?(): boolean;
}

export interface Selection { fleetId: Id | null; systemId: Id | null }

export interface UIEvents {
  /** game state was mutated — redraw */
  state: void;
  /** a game was started/loaded (payload true) or we returned to the main menu (false) */
  game: boolean;
  selection: Selection;
  /** a screen opened (name) or closed (null) */
  screen: ScreenName | null;
  /** please centre the map on this hex */
  focus: Hex;
  /** a new turn has begun for the human (after AI + economy processing) */
  turn: number;
  /** long work started/finished (AI turns) — show/hide a "processing" indicator */
  busy: boolean;
  /** the human gave a move order; `moved` are the hexes entered — the map animates it */
  fleetMoved: { fleetId: Id; from: Hex; moved: Hex[] };
  /** tutorial hooks: any module may emit a named hint, e.g. 'fleet-selected', 'queue-added' */
  hint: string;
}

export interface UI {
  /** current game or null on the main menu */
  state: GameState | null;
  /** current game; throws if none (use inside in-game code) */
  readonly game: GameState;
  selection: Selection;
  readonly screen: ScreenName | null;
  readonly busy: boolean;
  layers: { map: HTMLElement; hud: HTMLElement; overlay: HTMLElement; tutorial: HTMLElement; toast: HTMLElement };
  audio: AudioApi;
  actions: Actions;

  on<K extends keyof UIEvents>(event: K, fn: (payload: UIEvents[K]) => void): () => void;
  emit<K extends keyof UIEvents>(event: K, payload: UIEvents[K]): void;
  /** Tell everyone the game state changed. Coalesced to one redraw per animation frame. */
  refresh(): void;
  select(sel: Partial<Selection>): void;
  registerScreen(name: ScreenName, screen: Screen): void;
  openScreen(name: ScreenName, params?: any): void;
  /** Close the open screen (respects canClose unless force). */
  closeScreen(force?: boolean): void;
  toast(text: string, kind?: 'info' | 'good' | 'bad'): void;
  focusHex(hex: Hex): void;
  setBusy(busy: boolean): void;
}

export function createUI(root: HTMLElement): UI {
  const layer = (id: string) => root.appendChild(h('div', { id, class: 'layer' }));
  const layers = {
    map: layer('layer-map'), hud: layer('layer-hud'), overlay: layer('layer-overlay'),
    tutorial: layer('layer-tutorial'), toast: layer('layer-toast'),
  };
  const listeners: { [K in keyof UIEvents]?: Set<(p: any) => void> } = {};
  const screens: Partial<Record<ScreenName, Screen>> = {};
  let current: { name: ScreenName; screen: Screen; root: HTMLElement } | null = null;
  let refreshQueued = false;
  let busy = false;

  const ui: UI = {
    state: null,
    get game() {
      if (!ui.state) throw new Error('No game in progress');
      return ui.state;
    },
    selection: { fleetId: null, systemId: null },
    get screen() { return current?.name ?? null; },
    get busy() { return busy; },
    layers,
    audio: createAudio(),
    actions: null as unknown as Actions,

    on(event, fn) {
      (listeners[event] ??= new Set()).add(fn);
      return () => listeners[event]!.delete(fn);
    },
    emit(event, payload) {
      listeners[event]?.forEach((fn) => {
        try { fn(payload); } catch (err) { console.error(`UI listener for "${event}" failed`, err); }
      });
    },
    refresh() {
      if (refreshQueued) return;
      refreshQueued = true;
      requestAnimationFrame(() => {
        refreshQueued = false;
        // drop selections that no longer exist
        const g = ui.state;
        if (g) {
          if (ui.selection.fleetId && !g.fleets[ui.selection.fleetId]) ui.selection.fleetId = null;
          if (ui.selection.systemId && !g.systems[ui.selection.systemId]) ui.selection.systemId = null;
        }
        ui.emit('state', undefined);
        try { current?.screen.onStateChange?.(); } catch (err) { console.error('screen.onStateChange failed', err); }
      });
    },
    select(sel) {
      ui.selection = { ...ui.selection, ...sel };
      ui.emit('selection', ui.selection);
    },
    registerScreen(name, screen) { screens[name] = screen; },
    openScreen(name, params) {
      const screen = screens[name];
      if (!screen) { console.warn(`Screen "${name}" is not registered`); return; }
      if (current) ui.closeScreen(true);
      const el = h('div', { class: `screen screen-${name}` });
      layers.overlay.appendChild(el);
      layers.overlay.classList.add('open');
      current = { name, screen, root: el };
      try { screen.mount(el, params ?? {}); } catch (err) { console.error(`Screen "${name}" failed to mount`, err); }
      ui.emit('screen', name);
    },
    closeScreen(force = false) {
      if (!current) return;
      if (!force && current.screen.canClose && !current.screen.canClose()) return;
      const c = current;
      current = null;
      try { c.screen.unmount?.(); } catch (err) { console.error('screen.unmount failed', err); }
      c.root.remove();
      layers.overlay.classList.remove('open');
      ui.emit('screen', null);
    },
    toast(text, kind = 'info') {
      const el = h('div', { class: `toast toast-${kind}`, text });
      layers.toast.appendChild(el);
      setTimeout(() => el.classList.add('fade'), 2600);
      setTimeout(() => el.remove(), 3200);
    },
    focusHex(hex) { ui.emit('focus', hex); },
    setBusy(b) { busy = b; ui.emit('busy', b); },
  };
  ui.actions = createActions(ui);
  return ui;
}
