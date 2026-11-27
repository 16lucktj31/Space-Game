/** Notifications (top-left): this turn's news as cards, plus the full event log. */
import type { Sfx } from '../../audio';
import { HUMAN, type EventType, type GameEvent, type GameState } from '../../core/types';
import type { UI } from '../app';
import { h } from '../dom';
import { hudExt, icon, plural, smartRender, tip, type SvgName } from './util';

interface EventStyle { icon: SvgName; cls: string; label: string }
export const EVENT_STYLE: Record<EventType, EventStyle> = {
  research_done: { icon: 'research', cls: 'ev-research', label: 'Research complete' },
  ship_built: { icon: 'ship', cls: 'ev-build', label: 'Ship built' },
  building_built: { icon: 'building', cls: 'ev-build', label: 'Building complete' },
  project_built: { icon: 'project', cls: 'ev-good', label: 'Project complete' },
  enemy_spotted: { icon: 'eye', cls: 'ev-danger', label: 'Enemy spotted' },
  first_contact: { icon: 'diplomacy', cls: 'ev-diplo', label: 'First contact' },
  system_claimed: { icon: 'flag', cls: 'ev-good', label: 'System claimed' },
  system_lost: { icon: 'alert', cls: 'ev-danger', label: 'System lost' },
  system_captured: { icon: 'flag', cls: 'ev-good', label: 'System captured' },
  battle: { icon: 'swords', cls: 'ev-danger', label: 'Battle' },
  diplomacy: { icon: 'diplomacy', cls: 'ev-diplo', label: 'Diplomacy' },
  economy: { icon: 'coin', cls: 'ev-warn', label: 'Economy' },
  blackhole: { icon: 'blackhole', cls: 'ev-warn', label: 'Black hole' },
  eliminated: { icon: 'skull', cls: 'ev-danger', label: 'Faction eliminated' },
  victory: { icon: 'victory', cls: 'ev-good', label: 'Victory' },
  info: { icon: 'info', cls: 'ev-info', label: 'Notice' },
};
const styleOf = (ev: GameEvent): EventStyle => EVENT_STYLE[ev.type] ?? EVENT_STYLE.info;

const MAX_CARDS = 6;

export function initNotifications(ui: UI, root: HTMLElement): { toggleLog(): void } {
  let logOpen = false;
  let seen = new Set<string>();

  const mine = (g: GameState): GameEvent[] => g.events.filter((e) => e.player === HUMAN);
  /** News the player has not dismissed: things that happened during the last turn change or since. */
  function current(g: GameState): GameEvent[] {
    const gone = hudExt(g).dismissed;
    return mine(g).filter((e) => e.turn >= g.turn - 1 && !gone.includes(e.id)).reverse();
  }

  function activate(ev: GameEvent): void {
    ui.audio.play('select');
    if (ev.hex) { ui.focusHex(ev.hex); return; }
    if (ev.type === 'research_done') ui.openScreen('research');
    else if (ev.type === 'diplomacy' || ev.type === 'first_contact') ui.openScreen('diplomacy');
    else if (ev.type === 'info' && /scientists are idle/i.test(ev.text)) ui.openScreen('research');
  }
  const whereHint = (ev: GameEvent): string =>
    ev.hex ? 'Click to show this on the map'
      : ev.type === 'research_done' ? 'Click to open the research screen'
        : ev.type === 'diplomacy' || ev.type === 'first_contact' ? 'Click to open the diplomacy screen' : '';

  function dismiss(ids: string[]): void {
    const g = ui.state; if (!g) return;
    const ext = hudExt(g);
    const alive = new Set(g.events.map((e) => e.id));
    ext.dismissed = [...new Set([...ext.dismissed, ...ids])].filter((id) => alive.has(id));
    render.update();
  }

  function card(ev: GameEvent): HTMLElement {
    const st = styleOf(ev);
    const hint = whereHint(ev);
    const el = h('div', { class: `note ${st.cls} hud-el ${hint ? 'clickable' : ''}`, dataset: { id: ev.id, type: ev.type }, onclick: () => activate(ev) },
      icon(st.icon, 'note-icon'),
      h('div', { class: 'note-body' }, h('div', { class: 'note-label', text: st.label }), h('div', { class: 'note-text', text: ev.text })),
      h('button', { class: 'x-btn note-x', type: 'button', attrs: { 'aria-label': 'Dismiss' }, onclick: (e: MouseEvent) => { e.stopPropagation(); ui.audio.play('click'); dismiss([ev.id]); } }, icon('close')));
    if (hint) tip(el, hint);
    return el;
  }

  function logView(g: GameState): HTMLElement {
    const events = mine(g).slice().reverse();
    const groups: { turn: number; items: GameEvent[] }[] = [];
    for (const e of events) {
      const last = groups[groups.length - 1];
      if (last && last.turn === e.turn) last.items.push(e); else groups.push({ turn: e.turn, items: [e] });
    }
    return h('div', { class: 'panel note-log hud-el' },
      h('div', { class: 'panel-title' }, h('span', {}, 'Event log'),
        h('button', { class: 'x-btn', type: 'button', attrs: { 'aria-label': 'Close the event log' }, onclick: () => toggleLog() }, icon('close'))),
      h('div', { class: 'note-log-body', dataset: { scroll: 'log' } },
        groups.length === 0 ? h('div', { class: 'faint note-empty', text: 'Nothing has happened yet. News about your empire will be recorded here.' }) : null,
        groups.map((gr) => h('div', { class: 'log-group' },
          h('div', { class: 'log-turn', text: `Turn ${gr.turn}` }),
          gr.items.map((ev) => {
            const st = styleOf(ev);
            const hint = whereHint(ev);
            const row = h('div', { class: `log-row ${st.cls} ${hint ? 'clickable' : ''}`, onclick: () => activate(ev) }, icon(st.icon, 'note-icon'), h('span', { text: ev.text }));
            if (hint) tip(row, hint);
            return row;
          })))));
  }

  const render = smartRender(root, () => {
    const g = ui.state;
    if (!g) return '';
    return `${logOpen}|${g.turn}|${g.events.length}|${g.events[g.events.length - 1]?.id ?? ''}|${hudExt(g).dismissed.length}`;
  }, () => {
    const g = ui.state;
    if (!g) return null;
    const cur = current(g);
    const logBtn = h('button', { class: `btn btn-small btn-ghost hud-el ${logOpen ? 'active' : ''}`, type: 'button', onclick: () => toggleLog() }, icon('log'), ' Event log');
    tip(logBtn, 'Show or hide the history of everything that has happened in this game.');
    const header = h('div', { class: 'note-head' },
      h('span', { class: 'note-count', text: cur.length ? `${plural(cur.length, 'notification')}` : 'No new notifications' }),
      h('span', { class: 'grow' }),
      cur.length > 1 && !logOpen ? h('button', { class: 'btn btn-small btn-ghost hud-el', type: 'button', onclick: () => { ui.audio.play('click'); dismiss(cur.map((e) => e.id)); } }, 'Clear all') : null,
      logBtn);
    if (logOpen) return [header, logView(g)];
    const shown = cur.slice(0, MAX_CARDS);
    const more = cur.length - shown.length;
    return [header, h('div', { class: 'note-list' }, shown.map(card),
      more > 0 ? h('button', { class: 'note-more hud-el', type: 'button', onclick: () => toggleLog() }, `+ ${more} more — open the event log`) : null)];
  });

  function toggleLog(): void {
    logOpen = !logOpen;
    ui.audio.play(logOpen ? 'open' : 'close');
    render.update();
  }

  // one sound per kind of news when a new turn starts — never one per event
  ui.on('turn', () => {
    const g = ui.state; if (!g) return;
    const fresh = mine(g).filter((e) => !seen.has(e.id));
    for (const e of mine(g)) seen.add(e.id);
    if (fresh.length === 0) return;
    const types = new Set(fresh.map((e) => e.type));
    const sounds: Sfx[] = [];
    if (types.has('enemy_spotted') || types.has('system_lost')) sounds.push('enemy_spotted');
    if (types.has('research_done')) sounds.push('research_done');
    if (types.has('ship_built') || types.has('building_built') || types.has('project_built')) sounds.push('build_done');
    if (sounds.length === 0) sounds.push('notify');
    sounds.slice(0, 2).forEach((s, i) => setTimeout(() => ui.audio.play(s), 350 + i * 450));
  });
  ui.on('game', (on) => {
    logOpen = false;
    seen = new Set(ui.state && on ? mine(ui.state).map((e) => e.id) : []);
    render.update(true);
  });
  ui.on('state', () => render.update());
  return { toggleLog };
}
