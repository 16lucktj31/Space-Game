/** Global keyboard shortcuts. While a screen is open only Esc is handled here (screens own their keys). */
import { playerSystems } from '../../core/state';
import { HUMAN } from '../../core/types';
import type { UI } from '../app';
import { selectNextIdleFleet } from './attention';
import type { EndTurnApi } from './endTurn';
import { quickLoad, quickSave } from './saves';
import type { TopbarApi } from './topbar';
import { isModalOpen, refuse } from './util';

/** [keys, description] — a key starting with "+" is pressed together with the one before it. */
export const SHORTCUT_HELP: [string[], string][] = [
  [['Enter'], 'End the turn — or jump to whatever still needs your attention'],
  [['Shift', '+Enter'], 'End the turn right away, even if something is waiting'],
  [['Space', 'Tab'], 'Select the next fleet that can still move and has no orders'],
  [['R'], 'Research screen'],
  [['B'], 'Ship designer (blueprints)'],
  [['P'], 'Diplomacy screen'],
  [['V'], 'Victory progress'],
  [['C'], 'Jump to your capital'],
  [['N'], 'Jump to your next colony'],
  [['H', '?', 'F1'], 'This help'],
  [['M'], 'Sound on / off'],
  [['F5'], 'Quick save'],
  [['F9'], 'Quick load'],
  [['Esc'], 'Close the open screen or panel, clear the selection, or open the game menu'],
];
export const MOUSE_HELP: [string, string][] = [
  ['Left-click a fleet or star', 'Select it. Its panel opens with everything you can do.'],
  ['Right-click a hex', 'Send the selected fleet there. Far-away targets take several turns; the fleet remembers the route.'],
  ['Right-click an enemy', 'Attack it (only if you are at war with its owner).'],
  ['Drag the map', 'Scroll around the galaxy.'],
  ['Mouse wheel', 'Zoom in and out.'],
  ['Click the minimap', 'Jump to that part of the galaxy.'],
  ['Hover', 'Show an explanation of whatever is under the pointer.'],
];

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
  if (el.tagName === 'INPUT') {
    const type = (el as HTMLInputElement).type;
    return !['checkbox', 'radio', 'range', 'button', 'submit', 'file'].includes(type);
  }
  return false;
}

export function initShortcuts(ui: UI, endTurn: EndTurnApi, topbar: TopbarApi, extra: { closePopovers(): boolean }): void {
  let colonyIdx = -1;

  function nextColony(): void {
    const g = ui.game;
    const mine = playerSystems(g, HUMAN).sort((a, b) => Number(!!b.colony?.isCapital) - Number(!!a.colony?.isCapital) || a.name.localeCompare(b.name));
    if (mine.length === 0) { refuse(ui, 'You have no colonies'); return; }
    const cur = mine.findIndex((s) => s.id === ui.selection.systemId);
    colonyIdx = cur >= 0 ? (cur + 1) % mine.length : (colonyIdx + 1) % mine.length;
    const sys = mine[colonyIdx];
    ui.audio.play('select');
    ui.select({ systemId: sys.id, fleetId: null });
    ui.focusHex(sys.hex);
  }
  function capital(): void {
    const g = ui.game;
    const id = g.players[HUMAN].capitalSystemId;
    const sys = id ? g.systems[id] : null;
    if (!sys || sys.owner !== HUMAN) { nextColony(); return; }
    ui.audio.play('select');
    ui.select({ systemId: sys.id, fleetId: null });
    ui.focusHex(sys.hex);
  }
  const open = (name: 'research' | 'designer' | 'diplomacy' | 'help' | 'menu'): void => { ui.audio.play('open'); ui.openScreen(name); };

  window.addEventListener('keydown', (ev) => {
    if (isModalOpen() || ev.defaultPrevented) return;
    if (isTyping(ev.target)) return;
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const k = ev.key;

    // a screen is open: Esc closes it, everything else belongs to the screen
    if (ui.screen) {
      if (k === 'Escape') {
        if (ui.screen === 'menu' && !ui.state) return; // the main menu handles its own Esc
        const before = ui.screen;
        ui.closeScreen();
        if (ui.screen !== before) ui.audio.play('close');
        ev.preventDefault();
        ev.stopPropagation();
      }
      return;
    }
    if (!ui.state) return;

    const done = () => { ev.preventDefault(); };
    switch (k) {
      case 'Enter': done(); if (ev.repeat) return; if (ev.shiftKey) endTurn.force(); else endTurn.press(); return;
      case ' ': case 'Tab':
        done();
        if (!selectNextIdleFleet(ui)) { if (!ev.repeat) ui.toast('Every fleet has its orders — nothing is waiting'); } else ui.audio.play('select');
        return;
      case 'Escape':
        done();
        if (extra.closePopovers()) return;
        if (ui.selection.fleetId || ui.selection.systemId) { ui.audio.play('close'); ui.select({ fleetId: null, systemId: null }); return; }
        open('menu');
        return;
      case 'F1': done(); open('help'); return;
      case 'F5': done(); if (!ev.repeat) quickSave(ui); return;
      case 'F9': done(); if (!ev.repeat) void quickLoad(ui); return;
      case '?': done(); open('help'); return;
    }
    if (ev.repeat) return;
    switch (k.toLowerCase()) {
      case 'r': done(); open('research'); return;
      case 'b': done(); open('designer'); return; // not D: W/A/S/D pan the map
      case 'p': done(); open('diplomacy'); return;
      case 'v': done(); topbar.toggleVictory(); return;
      case 'c': done(); capital(); return;
      case 'n': done(); nextColony(); return;
      case 'h': done(); open('help'); return;
      case 'm': done(); topbar.toggleMute(); return;
    }
  }, true);
}
