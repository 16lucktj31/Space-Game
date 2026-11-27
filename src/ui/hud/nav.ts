/** Screen navigation glue: "back to the menu" behaviour for the help and save screens. */
import type { ScreenName, UI } from '../app';

let returnTo: ScreenName | null = null;

/** Open a screen from the menu; closing it brings the menu back. */
export function openFromMenu(ui: UI, name: ScreenName, params?: unknown): void {
  ui.openScreen(name, params);
  returnTo = 'menu';
}

export function initNav(ui: UI): void {
  ui.on('game', () => { returnTo = null; });
  ui.on('screen', (name) => {
    if (name) { returnTo = null; return; }
    // a screen just closed: after the dust settles, go back to the menu if that is where we came from,
    // and never leave the player on an empty page when no game is running
    setTimeout(() => {
      if (ui.screen) return;
      if (returnTo === 'menu' || !ui.state) { returnTo = null; ui.openScreen('menu'); }
    }, 0);
  });
}
