/**
 * HUD & MENUS — everything around the map: top bar, End Turn, notifications, fleet panel, colony panel,
 * the main menu / new game / pause menu, save & load, victory, help, and the keyboard shortcuts.
 */
import type { UI } from '../app';
import { h } from '../dom';
import { initColonyPanel } from './colonyPanel';
import { initEndTurn } from './endTurn';
import { initFleetPanel } from './fleetPanel';
import { initHelp } from './help';
import './hud.css';
import { initMenu } from './menu';
import { initNav } from './nav';
import { initNotifications } from './notifications';
import { initSaves } from './saves';
import { initShortcuts } from './shortcuts';
import { initTopbar } from './topbar';
import { hideTip, installTooltips } from './util';
import { initVictory } from './victory';

export function initHud(ui: UI): void {
  installTooltips();

  // in-game HUD: one root inside #layer-hud, hidden while no game is running
  const hud = h('div', { id: 'hud', class: 'hud hidden' });
  const topbar = h('div', { id: 'topbar', class: 'hud-el' });
  const notifications = h('div', { id: 'notifications' });
  const colonyPanel = h('div', { id: 'colony-panel', class: 'panel hud-el' });
  const fleetPanel = h('div', { id: 'fleet-panel', class: 'panel hud-el' });
  hud.append(topbar, notifications, colonyPanel, fleetPanel);
  ui.layers.hud.appendChild(hud);

  const topbarApi = initTopbar(ui, topbar);
  const notes = initNotifications(ui, notifications);
  initColonyPanel(ui, colonyPanel);
  initFleetPanel(ui, fleetPanel);
  const endTurn = initEndTurn(ui, hud);
  void notes;

  ui.on('game', (running) => {
    hud.classList.toggle('hidden', !running);
    hideTip();
  });
  ui.on('screen', () => hideTip());
  ui.on('busy', (busy) => hud.classList.toggle('is-busy', busy));

  // a clicked button should not keep the keyboard focus (Enter / Space are game shortcuts)
  hud.addEventListener('click', (ev) => {
    const b = (ev.target as HTMLElement | null)?.closest?.('button');
    if (b && document.activeElement === b) b.blur();
  });
  // keep the browser's own right-click menu off the HUD
  hud.addEventListener('contextmenu', (ev) => { if (!(ev.target as HTMLElement).closest('input')) ev.preventDefault(); });

  // screens
  initNav(ui);
  initMenu(ui);
  initSaves(ui);
  initVictory(ui);
  initHelp(ui);

  initShortcuts(ui, endTurn, topbarApi, {
    closePopovers: () => {
      const pop = document.querySelector('.victory-pop');
      if (pop) { topbarApi.toggleVictory(); return true; }
      return false;
    },
  });
}
