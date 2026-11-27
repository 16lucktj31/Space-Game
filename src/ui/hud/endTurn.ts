/** The big End Turn button (bottom-right) with Civ-style "needs attention" behaviour. */
import { canEndTurn as coreCanEndTurn } from '../../core/turn';
import type { GameState } from '../../core/types';
import type { UI } from '../app';
import { h } from '../dom';
import { allAttention, nextAttention, visitAttention } from './attention';
import { kbd, refuse, tip, tipBox } from './util';

const canEndTurn = (g: GameState): { ok: boolean; reason?: string } => (g.winner ? { ok: false, reason: 'The game is over' } : coreCanEndTurn(g));

export interface EndTurnApi {
  /** Enter: jump to whatever needs attention, or end the turn when nothing does. */
  press(): void;
  /** Shift+Enter: end the turn no matter what. */
  force(): void;
}

export function initEndTurn(ui: UI, root: HTMLElement): EndTurnApi {
  const title = h('span', { class: 'et-title' });
  const sub = h('span', { class: 'et-sub' });
  const spinner = h('span', { class: 'et-spinner' });
  const button = h('button', { id: 'btn-end-turn', class: 'end-turn hud-el', type: 'button', onclick: (ev: MouseEvent) => (ev.shiftKey ? force() : press()) },
    spinner, h('span', { class: 'et-text' }, title, sub));
  const anyway = h('button', { class: 'et-anyway hud-el', type: 'button', onclick: () => force() }, 'End turn anyway ', kbd('Shift'), '+', kbd('Enter'));
  tip(anyway, 'End the turn now, even though something is still waiting for your attention.');
  const wrap = h('div', { class: 'end-turn-wrap' }, anyway, button);
  root.appendChild(wrap);

  tip(button, () => {
    const g = ui.state; if (!g) return null;
    if (ui.busy) return tipBox('Processing turn…', 'The other factions are taking their turns.');
    const can = canEndTurn(g);
    if (!can.ok) return tipBox('Cannot end the turn yet', can.reason ?? '');
    const next = nextAttention(ui);
    const rest = allAttention(ui);
    if (next) {
      return tipBox(next.label, next.detail,
        rest.length > 1 && h('div', { class: 'dim tip-para', text: `${rest.length} things could use your attention this turn.` }),
        h('div', { class: 'faint tip-para' }, 'Click or press ', kbd('Enter'), ' to go there. ', kbd('Shift'), '+', kbd('Enter'), ' ends the turn anyway.'));
    }
    return tipBox('End Turn', 'Finish your turn. The other factions move, battles are fought, and your colonies produce.',
      h('div', { class: 'faint tip-para' }, 'Shortcut ', kbd('Enter')));
  });

  function force(): void {
    const g = ui.state;
    if (!g || ui.busy) return;
    const can = canEndTurn(g);
    if (!can.ok) { refuse(ui, can.reason ?? 'You cannot end the turn right now'); return; }
    void ui.actions.endTurn();
  }
  function press(): void {
    const g = ui.state;
    if (!g || ui.busy) return;
    const can = canEndTurn(g);
    if (!can.ok) { refuse(ui, can.reason ?? 'You cannot end the turn right now'); return; }
    const next = nextAttention(ui);
    if (next) { ui.audio.play('select'); visitAttention(ui, next); update(); return; }
    void ui.actions.endTurn();
  }

  function update(): void {
    const g = ui.state;
    if (!g) return;
    const can = canEndTurn(g);
    const next = !ui.busy && can.ok ? nextAttention(ui) : null;
    button.classList.toggle('busy', ui.busy);
    button.classList.toggle('blocked', !ui.busy && !can.ok);
    button.classList.toggle('attention', !!next);
    button.classList.toggle('ready', !ui.busy && can.ok && !next);
    button.disabled = ui.busy;
    button.dataset.mode = ui.busy ? 'busy' : !can.ok ? 'blocked' : next ? next.kind : 'ready';
    anyway.classList.toggle('hidden', !next);
    if (ui.busy) { title.textContent = 'Processing turn…'; sub.textContent = 'Other factions are moving'; }
    else if (!can.ok) { title.textContent = g.phase === 'gameover' || g.winner ? 'Game over' : 'Battle pending'; sub.textContent = can.reason ?? ''; }
    else if (next) { title.textContent = next.label; sub.replaceChildren('Needs attention · click to view'); }
    else { title.textContent = 'End Turn'; sub.replaceChildren(`Turn ${g.turn} `, kbd('Enter')); }
  }
  ui.on('state', update);
  ui.on('busy', update);
  ui.on('selection', update);
  ui.on('screen', update);
  ui.on('game', (on) => { if (on) update(); });
  return { press, force };
}
