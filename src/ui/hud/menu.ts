/** The 'menu' screen: main menu + New Game form when no game is running, the pause menu during a game. */
import { GALAXY_RADIUS, PLAYER_COLORS } from '../../core/data/rules';
import { randomSeedText } from '../../core/rng';
import { AUTOSAVE_SLOT, hasAutosave, listSaves, loadFromSlot } from '../../core/save';
import { DEFAULT_SETTINGS } from '../../core/setup';
import type { Difficulty, GalaxySize, GameSettings } from '../../core/types';
import type { UI } from '../app';
import { h } from '../dom';
import { openFromMenu } from './nav';
import { btn, cap, confirmDialog, icon, kbd, refuse, tip } from './util';

const SIZE_INFO: Record<GalaxySize, { label: string; blurb: string }> = {
  small: { label: 'Small', blurb: 'A short, crowded game' },
  medium: { label: 'Medium', blurb: 'The standard experience' },
  large: { label: 'Large', blurb: 'A long game with room to grow' },
};
const DIFF_INFO: Record<Difficulty, { label: string; blurb: string }> = {
  easy: { label: 'Easy', blurb: 'Rivals earn 25% less and rarely pick a fight. Best for learning the game.' },
  normal: { label: 'Normal', blurb: 'A fair fight. Everyone plays by exactly the same rules.' },
  hard: { label: 'Hard', blurb: 'Rivals earn 30% more and are quick to declare war. They still never cheat on what they can see.' },
};
const hexCount = (size: GalaxySize): number => { const r = GALAXY_RADIUS[size]; return 3 * r * (r + 1) + 1; };
const systemGuess = (size: GalaxySize): number => Math.round((hexCount(size) * 0.095) / 5) * 5;

export function initMenu(ui: UI): void {
  // the form remembers what you typed while the page is open
  const form: GameSettings = { ...DEFAULT_SETTINGS, seed: randomSeedText() };
  let view: 'home' | 'new' = 'home';
  let root: HTMLElement | null = null;

  function start(): void {
    const settings: GameSettings = {
      ...form,
      playerName: form.playerName.trim() || DEFAULT_SETTINGS.playerName,
      seed: form.seed.trim() || randomSeedText(),
    };
    view = 'home';
    form.seed = randomSeedText(); // a fresh suggestion next time
    ui.actions.newGame(settings);
  }

  function continueGame(): void {
    const state = loadFromSlot(AUTOSAVE_SLOT);
    if (!state) { refuse(ui, 'The autosave could not be loaded. It may be damaged or from an older version of the game.'); render(); return; }
    ui.actions.loadGame(state);
    ui.toast(`Welcome back — turn ${state.turn}`, 'good');
  }

  // ── main menu ──
  function home(): HTMLElement {
    const auto = hasAutosave() ? listSaves().find((s) => s.slot === AUTOSAVE_SLOT) : undefined;
    const canContinue = hasAutosave();
    const item = (label: string, sub: string, ico: Parameters<typeof icon>[0], fn: () => void, primary = false, id?: string) =>
      btn(ui, [icon(ico, 'mm-ico'), h('span', { class: 'mm-text' }, h('span', { class: 'mm-label', text: label }), h('span', { class: 'mm-sub', text: sub }))], fn, { class: `mm-btn ${primary ? 'btn-primary' : ''}`, id });
    return h('div', { class: 'mm-home' },
      h('div', { class: 'mm-title-wrap' },
        h('div', { class: 'mm-kicker', text: 'A turn-based strategy game among the stars' }),
        h('h1', { class: 'mm-title', text: 'SPACE GAME' }),
        h('div', { class: 'mm-tagline', text: 'Explore · Expand · Research · Conquer' })),
      h('div', { class: 'mm-buttons' },
        canContinue ? item('Continue', auto ? `Turn ${auto.turn} · galaxy ${auto.seed}` : 'Pick up where you left off', 'play', continueGame, true, 'menu-continue') : null,
        item('New Game', 'Set up a fresh galaxy', 'logo', () => { view = 'new'; render(); }, !canContinue, 'menu-new'),
        item('Load Game', 'Open a saved game or import a save file', 'save', () => openFromMenu(ui, 'saves'), false, 'menu-load'),
        item('How to Play', 'The rules in five minutes', 'help', () => openFromMenu(ui, 'help'), false, 'menu-help')),
      h('div', { class: 'mm-foot faint' }, 'Your game is saved automatically at the end of every turn.'));
  }

  // ── new game form ──
  function newGame(): HTMLElement {
    const seg = <T extends string | number>(values: T[], current: T, label: (v: T) => string, set: (v: T) => void, tipOf?: (v: T) => string) =>
      h('div', { class: 'seg' }, values.map((v) => {
        const b = h('button', { class: `seg-btn ${v === current ? 'active' : ''}`, type: 'button', dataset: { value: String(v) }, onclick: () => { ui.audio.play('click'); set(v); render(); } }, label(v));
        if (tipOf) tip(b, tipOf(v));
        return b;
      }));
    const field = (label: string, control: Node, note?: string | Node) =>
      h('div', { class: 'ng-field' }, h('label', { text: label }), h('div', { class: 'ng-control' }, control, note ? h('div', { class: 'ng-note dim' }, note) : null));

    const name = h('input', { type: 'text', id: 'ng-name', value: form.playerName, maxLength: 28, placeholder: DEFAULT_SETTINGS.playerName, oninput: () => { form.playerName = name.value; } });
    const seed = h('input', { type: 'text', id: 'ng-seed', class: 'mono', value: form.seed, maxLength: 32, placeholder: 'Any text', oninput: () => { form.seed = seed.value; } });
    const dice = btn(ui, [icon('dice'), ' Randomise'], () => { form.seed = randomSeedText(); seed.value = form.seed; }, { class: 'ng-dice', id: 'ng-dice', tip: 'Pick a new random seed' });
    const tutorial = h('input', { type: 'checkbox', id: 'ng-tutorial', checked: form.tutorial, onchange: () => { form.tutorial = tutorial.checked; ui.audio.play('click'); } });

    const swatches = h('div', { class: 'ng-swatches' }, PLAYER_COLORS.map((c) => {
      const b = h('button', { class: `ng-swatch ${c === form.playerColor ? 'active' : ''}`, type: 'button', style: `--c:${c}`, dataset: { color: c }, attrs: { 'aria-label': `Faction colour ${c}` }, onclick: () => { ui.audio.play('click'); form.playerColor = c; render(); } });
      return tip(b, 'The colour of your ships, borders and colonies on the map');
    }));

    return h('div', { class: 'panel ng' },
      h('div', { class: 'panel-title' }, h('span', { text: 'New Game' }), h('span', { class: 'faint ng-title-note', text: 'Set up your galaxy' })),
      h('form', { class: 'ng-body', onsubmit: (ev: Event) => { ev.preventDefault(); ui.audio.play('click'); start(); } },
        h('div', { class: 'ng-cols' },
          h('div', { class: 'ng-col' },
            h('h3', { text: 'Your faction' }),
            field('Faction name', name),
            field('Colour', swatches),
            h('h3', { text: 'Learning' }),
            h('label', { class: 'ng-check' }, tutorial, h('span', {}, h('b', { text: 'Play the tutorial' }), h('span', { class: 'dim', text: ' — a guide walks you through your first turns. Recommended for your first game.' })))),
          h('div', { class: 'ng-col' },
            h('h3', { text: 'The galaxy' }),
            field('Galaxy size', seg<GalaxySize>(['small', 'medium', 'large'], form.galaxySize, (v) => SIZE_INFO[v].label, (v) => { form.galaxySize = v; }),
              `${SIZE_INFO[form.galaxySize].blurb} — ${hexCount(form.galaxySize)} hexes, about ${systemGuess(form.galaxySize)} star systems.`),
            field('Rival factions', seg<number>([2, 3, 4], form.aiCount, (v) => String(v), (v) => { form.aiCount = v; }),
              `You will face ${form.aiCount} computer-controlled empires, each with its own personality.`),
            field('Difficulty', seg<Difficulty>(['easy', 'normal', 'hard'], form.difficulty, (v) => DIFF_INFO[v].label, (v) => { form.difficulty = v; }, (v) => DIFF_INFO[v].blurb),
              DIFF_INFO[form.difficulty].blurb),
            field('Galaxy seed', h('div', { class: 'ng-seed-row' }, seed, dice), 'The same seed always creates the same galaxy. Share it with a friend to play the same map.'))),
        h('div', { class: 'ng-actions' },
          btn(ui, ['Back ', kbd('Esc')], () => { view = 'home'; render(); }, { class: 'btn-ghost btn-big', id: 'ng-back' }),
          h('span', { class: 'grow dim ng-summary', text: `${cap(form.galaxySize)} galaxy · ${form.aiCount} rivals · ${DIFF_INFO[form.difficulty].label}` }),
          h('button', { class: 'btn btn-primary btn-big', type: 'submit', id: 'ng-start' }, icon('play'), ' Start game'))));
  }

  // ── pause menu ──
  function pause(): HTMLElement {
    const g = ui.game;
    const vol = ui.audio.getVolumes();
    const slider = (label: string, value: number, set: (v: number) => void) => {
      const input = h('input', { type: 'range', min: '0', max: '100', value: String(Math.round(value * 100)), attrs: { 'aria-label': label }, oninput: () => set(Number(input.value) / 100), onchange: () => ui.audio.play('click') });
      return h('label', { class: 'pm-slider' }, h('span', { text: label }), input);
    };
    let sfx = vol.sfx; let music = vol.music;
    const mute = h('input', { type: 'checkbox', checked: ui.audio.isMuted(), onchange: () => { ui.audio.setMuted(mute.checked); ui.refresh(); } });
    const item = (label: string, ico: Parameters<typeof icon>[0], fn: () => void, cls = '', key?: string, id?: string) =>
      btn(ui, [icon(ico, 'mm-ico'), h('span', { class: 'grow pm-label', text: label }), key ? kbd(key) : null], fn, { class: `pm-btn ${cls}`, id });
    return h('div', { class: 'panel pm' },
      h('div', { class: 'panel-title' }, h('span', { text: 'Game menu' }), h('span', { class: 'faint', text: `Turn ${g.turn} · seed ${g.settings.seed}` })),
      h('div', { class: 'panel-body pm-body' },
        item('Resume game', 'play', () => ui.closeScreen(), 'btn-primary', 'Esc', 'pm-resume'),
        item('Save / Load', 'save', () => openFromMenu(ui, 'saves'), '', undefined, 'pm-saves'),
        item('How to Play', 'help', () => openFromMenu(ui, 'help'), '', 'H', 'pm-help'),
        h('div', { class: 'pm-audio' },
          h('h4', { text: 'Sound' }),
          slider('Effects', sfx, (v) => { sfx = v; ui.audio.setVolumes(sfx, music); }),
          slider('Music', music, (v) => { music = v; ui.audio.setVolumes(sfx, music); }),
          h('label', { class: 'ng-check' }, mute, h('span', {}, 'Mute everything ', kbd('M')))),
        item('Quit to main menu', 'exit', async () => {
          const ok = await confirmDialog(ui, { title: 'Quit to the main menu?', text: 'Your game is saved automatically, so you can pick it up again with "Continue".', confirm: 'Quit' });
          if (ok) ui.actions.quitToMenu();
        }, 'btn-ghost', undefined, 'pm-quit')));
  }

  function render(): void {
    if (!root) return;
    const inGame = !!ui.state;
    root.classList.toggle('menu-main', !inGame);
    root.classList.toggle('menu-pause', inGame);
    const body = inGame ? pause() : view === 'new' ? newGame() : home();
    const kids: Node[] = [];
    if (!inGame) kids.push(h('div', { class: 'mm-backdrop', attrs: { 'aria-hidden': 'true' } }, h('div', { class: 'mm-stars s1' }), h('div', { class: 'mm-stars s2' }), h('div', { class: 'mm-stars s3' }), h('div', { class: 'mm-planet' }), h('div', { class: 'mm-ring' })));
    kids.push(h('div', { class: 'menu-center', onmousedown: (ev: MouseEvent) => { if (inGame && ev.target === ev.currentTarget) { ui.audio.play('close'); ui.closeScreen(); } } }, body));
    root.replaceChildren(...kids);
    if (!inGame && view === 'new') (root.querySelector('#ng-name') as HTMLInputElement | null)?.focus();
  }

  const onKey = (ev: KeyboardEvent): void => {
    if (ev.key !== 'Escape' || ui.screen !== 'menu' || ui.state) return;
    if (view === 'new') { ev.preventDefault(); ui.audio.play('close'); view = 'home'; render(); }
  };

  ui.registerScreen('menu', {
    mount(el) {
      root = el;
      if (ui.state) view = 'home';
      render();
      window.addEventListener('keydown', onKey);
    },
    unmount() { root = null; window.removeEventListener('keydown', onKey); },
    canClose: () => !!ui.state,
  });
}
