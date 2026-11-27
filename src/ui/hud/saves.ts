/** The 'saves' screen: autosave, named save slots, export to / import from a file. Also quick save / quick load. */
import { AUTOSAVE_SLOT, deleteSave, exportFileName, exportToFile, importFromFile, listSaves, loadFromSlot, saveToSlot, type SaveInfo } from '../../core/save';
import type { UI } from '../app';
import { h } from '../dom';
import { btn, confirmDialog, icon, kbd, refuse, tip } from './util';

export const QUICKSAVE_SLOT = 'quicksave';
const MANUAL_PREFIX = 'save-';

function when(ts: number): string {
  if (!ts) return 'unknown date';
  const d = new Date(ts);
  const mins = Math.round((Date.now() - ts) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} minute${mins === 1 ? '' : 's'} ago`;
  const sameDay = new Date().toDateString() === d.toDateString();
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return sameDay ? `today at ${time}` : `${d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}, ${time}`;
}

export function quickSave(ui: UI): void {
  if (!ui.state) return;
  if (ui.busy) { refuse(ui, 'Wait until the turn has finished processing before saving'); return; }
  if (saveToSlot(ui.state, QUICKSAVE_SLOT, undefined, 'Quick save')) { ui.audio.play('click'); ui.toast(`Game saved (quick save, turn ${ui.state.turn})`, 'good'); }
  else refuse(ui, 'Could not save: your browser\'s storage is full or switched off. Use "Export to file" instead.');
}

export async function quickLoad(ui: UI): Promise<void> {
  if (ui.busy) { refuse(ui, 'Wait until the turn has finished processing'); return; }
  const info = listSaves().find((s) => s.slot === QUICKSAVE_SLOT);
  if (!info) { refuse(ui, 'There is no quick save yet. Press F5 to make one.'); return; }
  const ok = !ui.state || await confirmDialog(ui, { title: 'Load the quick save?', text: `Go back to turn ${info.turn} (saved ${when(info.savedAt)}). Anything you did since then is lost.`, confirm: 'Load' });
  if (!ok) return;
  const state = loadFromSlot(QUICKSAVE_SLOT);
  if (!state) { refuse(ui, 'The quick save could not be loaded. It may be damaged.'); return; }
  ui.actions.loadGame(state);
  ui.toast(`Quick save loaded — turn ${state.turn}`, 'good');
}

export function initSaves(ui: UI): void {
  let root: HTMLElement | null = null;

  async function load(info: SaveInfo): Promise<void> {
    if (ui.state) {
      const ok = await confirmDialog(ui, { title: `Load "${info.name}"?`, text: `You will go to turn ${info.turn} of galaxy ${info.seed}. Unsaved progress in the current game is lost.`, confirm: 'Load' });
      if (!ok) return;
    }
    const state = loadFromSlot(info.slot);
    if (!state) { refuse(ui, `"${info.name}" could not be loaded. The save is damaged or was made by a different version of the game.`); render(); return; }
    ui.actions.loadGame(state);
    ui.toast(`Loaded "${info.name}" — turn ${state.turn}`, 'good');
  }
  async function overwrite(info: SaveInfo): Promise<void> {
    if (!ui.state) return;
    const ok = await confirmDialog(ui, { title: `Overwrite "${info.name}"?`, text: `The old save (turn ${info.turn}) will be replaced by your current game (turn ${ui.state.turn}).`, confirm: 'Overwrite', danger: true });
    if (!ok || !ui.state) return;
    if (saveToSlot(ui.state, info.slot, undefined, info.name)) ui.toast(`Saved over "${info.name}"`, 'good');
    else refuse(ui, 'Could not save: your browser\'s storage is full or switched off.');
    render();
  }
  async function remove(info: SaveInfo): Promise<void> {
    const ok = await confirmDialog(ui, { title: `Delete "${info.name}"?`, text: 'This save will be gone for good.', confirm: 'Delete', danger: true });
    if (!ok) return;
    deleteSave(info.slot);
    ui.toast(`Deleted "${info.name}"`);
    render();
  }
  function saveNew(name: string): void {
    if (!ui.state) return;
    if (ui.busy) { refuse(ui, 'Wait until the turn has finished processing before saving'); return; }
    const label = name.trim() || `Turn ${ui.state.turn}`;
    const existing = listSaves().find((s) => s.slot.startsWith(MANUAL_PREFIX) && s.name.toLowerCase() === label.toLowerCase());
    if (existing) { void overwrite(existing); return; }
    if (saveToSlot(ui.state, `${MANUAL_PREFIX}${Date.now()}`, undefined, label)) { ui.audio.play('click'); ui.toast(`Game saved as "${label}"`, 'good'); }
    else refuse(ui, 'Could not save: your browser\'s storage is full or switched off. Use "Export to file" instead.');
    render();
  }

  function row(info: SaveInfo): HTMLElement {
    const special = info.slot === AUTOSAVE_SLOT ? 'Autosave' : info.slot === QUICKSAVE_SLOT ? 'Quick save' : null;
    return h('div', { class: `save-row ${special ? 'save-special' : ''}`, dataset: { slot: info.slot } },
      icon(info.slot === AUTOSAVE_SLOT ? 'bolt' : 'save', 'save-ico'),
      h('div', { class: 'grow save-main' },
        h('div', { class: 'save-name' }, h('b', { text: info.name }), special ? h('span', { class: 'badge', text: info.slot === AUTOSAVE_SLOT ? 'made every turn' : 'F5' }) : null),
        h('div', { class: 'dim save-meta', text: `Turn ${info.turn} · galaxy seed ${info.seed} · saved ${when(info.savedAt)}` })),
      btn(ui, 'Load', () => void load(info), { class: 'btn-primary', tip: 'Continue playing from this save' }),
      ui.state && !special ? btn(ui, 'Overwrite', () => void overwrite(info), { tip: 'Replace this save with your current game' }) : null,
      info.slot !== AUTOSAVE_SLOT ? btn(ui, [icon('trash')], () => void remove(info), { class: 'btn-ghost icon-btn', tip: 'Delete this save' }) : null);
  }

  function render(): void {
    if (!root) return;
    const inGame = !!ui.state;
    const all = listSaves();
    const order = (s: SaveInfo) => (s.slot === AUTOSAVE_SLOT ? 0 : s.slot === QUICKSAVE_SLOT ? 1 : 2);
    const saves = all.slice().sort((a, b) => order(a) - order(b) || b.savedAt - a.savedAt);

    const nameInput = h('input', { type: 'text', id: 'save-name', maxLength: 40, placeholder: inGame ? `Turn ${ui.game.turn}` : '', attrs: { 'aria-label': 'Name for the new save' } });
    const file = h('input', { type: 'file', id: 'save-import-file', accept: '.json,application/json', class: 'hidden', onchange: async () => {
      const f = file.files?.[0];
      file.value = '';
      if (!f) return;
      try {
        const state = await importFromFile(f);
        if (ui.state) {
          const ok = await confirmDialog(ui, { title: 'Load the imported game?', text: `"${f.name}" is a valid save (turn ${state.turn}, galaxy ${state.settings.seed}). Loading it replaces the game you are playing now.`, confirm: 'Load' });
          if (!ok) return;
        }
        ui.actions.loadGame(state);
        ui.toast(`Imported "${f.name}" — turn ${state.turn}`, 'good');
      } catch (err) {
        refuse(ui, `${err instanceof Error ? err.message : 'That file could not be read'}. Choose a .json file that was made with "Export to file".`);
      }
    } });

    root.replaceChildren(
      h('div', { class: 'screen-header' },
        icon('save', 'head-ico'), h('h2', { text: inGame ? 'Save & Load' : 'Load Game' }),
        h('span', { class: 'grow dim', text: inGame ? `Current game: turn ${ui.game.turn} · seed ${ui.game.settings.seed}` : 'Choose a saved game to continue.' }),
        btn(ui, ['Close ', kbd('Esc')], () => ui.closeScreen(), { sfx: 'close', id: 'saves-close' })),
      h('div', { class: 'screen-body saves-body' },
        h('div', { class: 'saves-col' },
          inGame ? h('div', { class: 'panel save-new' },
            h('div', { class: 'panel-title', text: 'Save the current game' }),
            h('form', { class: 'panel-body save-new-form', onsubmit: (ev: Event) => { ev.preventDefault(); saveNew(nameInput.value); } },
              nameInput,
              h('button', { class: 'btn btn-primary', type: 'submit', id: 'save-create' }, icon('save'), ' Save'),
              h('span', { class: 'dim save-new-note', text: 'Give it a name you will recognise, or leave it empty.' }))) : null,
          h('div', { class: 'panel saves-list' },
            h('div', { class: 'panel-title' }, h('span', { text: 'Saved games' }), h('span', { class: 'faint', text: `${saves.length} stored in this browser` })),
            h('div', { class: 'panel-body saves-rows' },
              saves.length === 0 ? h('div', { class: 'faint saves-empty', text: inGame ? 'No saves yet. The game also saves itself automatically at the end of every turn.' : 'No saved games yet. Start a new game, or import a save file.' }) : null,
              saves.map(row)))),
        h('div', { class: 'saves-col saves-side' },
          h('div', { class: 'panel' },
            h('div', { class: 'panel-title', text: 'Save files' }),
            h('div', { class: 'panel-body saves-files' },
              h('p', { class: 'dim', text: 'Saves normally live inside this browser. A save file lets you keep a backup or move a game to another computer.' }),
              tip(btn(ui, [icon('download'), ' Export to file'], () => {
                if (!ui.state) return;
                if (exportToFile(ui.state)) ui.toast(`Saved to your downloads as ${exportFileName(ui.state)}`, 'good');
                else refuse(ui, 'Your browser did not allow the download.');
              }, { disabled: !inGame, id: 'save-export' }), inGame ? 'Download the current game as a .json file' : 'Start or load a game first — then you can export it'),
              btn(ui, [icon('upload'), ' Import from file'], () => file.click(), { id: 'save-import', tip: 'Open a .json save file from your computer' }),
              file,
              h('div', { class: 'faint saves-keys' }, kbd('F5'), ' quick save   ', kbd('F9'), ' quick load'))))));
  }

  ui.registerScreen('saves', {
    mount(el) { root = el; render(); },
    unmount() { root = null; },
    onStateChange() { /* nothing live to update */ },
  });
}
