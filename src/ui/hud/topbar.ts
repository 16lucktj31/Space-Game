/** The top bar: logo, turn, seed, resources, current research, screen buttons, victory progress, mute, menu. */
import { BUILDINGS } from '../../core/data/buildings';
import { pendingProposals } from '../../core/diplomacy';
import { bankruptTurns, playerIncome, playerUpkeep } from '../../core/economy';
import { availableTechs, getTech, researchProgress } from '../../core/research';
import { playerSystems } from '../../core/state';
import { HUMAN } from '../../core/types';
import { victoryProgress } from '../../core/victory';
import type { UI } from '../app';
import { fmt, h, ICON, signed } from '../dom';
import { btn, icon, kbd, SVG, plural, progressBar, ticker, tip, tipBox, tipRow, turnsText } from './util';

export interface TopbarApi { toggleVictory(): void; toggleMute(): void }

export function initTopbar(ui: UI, root: HTMLElement): TopbarApi {
  // ── resources ──
  const creditsVal = h('span', { class: 'res-value mono' });
  const creditsNet = h('span', { class: 'res-delta mono' });
  const prodVal = h('span', { class: 'res-value mono' });
  const resVal = h('span', { class: 'res-value mono' });
  const tCredits = ticker(creditsVal);
  const tProd = ticker(prodVal);
  const tRes = ticker(resVal, (n) => `+${fmt(n)}`);

  const resCredits = h('div', { id: 'res-credits', class: 'res c-credits' },
    h('span', { class: 'res-icon', text: ICON.credits }),
    h('div', { class: 'res-text' }, h('span', { class: 'res-label', text: 'Credits' }), h('div', { class: 'res-nums' }, creditsVal, creditsNet)));
  const resProd = h('div', { id: 'res-production', class: 'res c-production' },
    h('span', { class: 'res-icon', text: ICON.production }),
    h('div', { class: 'res-text' }, h('span', { class: 'res-label', text: 'Production' }), h('div', { class: 'res-nums' }, prodVal)));
  const resRes = h('div', { id: 'res-research', class: 'res c-research' },
    h('span', { class: 'res-icon', text: ICON.research }),
    h('div', { class: 'res-text' }, h('span', { class: 'res-label', text: 'Research' }), h('div', { class: 'res-nums' }, resVal)));

  tip(resCredits, () => {
    const g = ui.state; if (!g) return null;
    const inc = playerIncome(g, HUMAN);
    const me = g.players[HUMAN];
    let buildings = 0;
    for (const s of playerSystems(g, HUMAN)) for (const b of s.colony?.buildings ?? []) buildings += BUILDINGS[b]?.upkeep ?? 0;
    const ships = Math.max(0, Math.round((playerUpkeep(g, HUMAN) - buildings) * 10) / 10);
    const broke = bankruptTurns(g, HUMAN);
    return tipBox('Credits',
      h('div', { class: 'dim tip-para', text: 'Your treasury. Credits pay the upkeep of ships and buildings, and let you rush construction.' }),
      tipRow('In the treasury', `${ICON.credits} ${fmt(me.credits)}`, 'c-credits'),
      h('div', { class: 'divider' }),
      tipRow('Colony income', signed(inc.credits), 'good'),
      tipRow('Ship upkeep', signed(-ships), ships > 0 ? 'bad' : ''),
      tipRow('Building upkeep', signed(-buildings), buildings > 0 ? 'bad' : ''),
      h('div', { class: 'divider' }),
      tipRow('Change per turn', signed(inc.net), inc.net < 0 ? 'bad' : 'good'),
      inc.net < 0 && h('div', { class: 'warn tip-para', text: me.credits + inc.net < 0
        ? `${ICON.warning} You cannot pay your upkeep. While the treasury is empty every colony's production is halved.`
        : `${ICON.warning} You are losing credits every turn. The treasury runs dry in ${turnsText(Math.floor(me.credits / -inc.net))}.` }),
      broke > 0 && h('div', { class: 'bad tip-para', text: `Bankrupt for ${plural(broke, 'turn')}. After 3 turns unpaid crews start scrapping ships.` }),
      h('div', { class: 'faint tip-para', text: 'Colonies with an empty build queue turn their production into credits (4 production → 1 credit).' }));
  });
  tip(resProd, () => {
    const g = ui.state; if (!g) return null;
    const inc = playerIncome(g, HUMAN);
    const n = playerSystems(g, HUMAN).length;
    return tipBox('Production',
      h('div', { class: 'dim tip-para', text: 'Industrial output. Each colony pours its own production into its own build queue to make ships and buildings.' }),
      tipRow(`Total from ${plural(n, 'colony', 'colonies')}`, `${ICON.production} ${fmt(inc.production)} per turn`, 'c-production'),
      h('div', { class: 'faint tip-para', text: 'Click a star system you own to see and manage its build queue.' }));
  });
  tip(resRes, () => {
    const g = ui.state; if (!g) return null;
    const inc = playerIncome(g, HUMAN);
    const rp = researchProgress(g, HUMAN, inc.research);
    const t = rp.current ? getTech(rp.current) : undefined;
    return tipBox('Research',
      h('div', { class: 'dim tip-para', text: 'Science from all your colonies. It is spent on the technology you are currently researching.' }),
      tipRow('Research per turn', `${ICON.research} +${fmt(inc.research)}`, 'c-research'),
      t ? tipRow('Researching', `${t.name} — ${turnsText(rp.turnsLeft)}`) : h('div', { class: 'warn tip-para', text: `${ICON.warning} Nothing is being researched — these points are wasted.` }));
  });

  // ── research mini widget ──
  const rwName = h('span', { class: 'rw-name' });
  const rwTurns = h('span', { class: 'rw-turns mono' });
  const rwBar = progressBar(0, 'rw-bar');
  const researchWidget = h('button', { class: 'research-widget hud-el', type: 'button', onclick: () => { ui.audio.play('click'); ui.openScreen('research'); } },
    h('div', { class: 'rw-top' }, rwName, rwTurns), rwBar);
  tip(researchWidget, () => {
    const g = ui.state; if (!g) return null;
    const inc = playerIncome(g, HUMAN);
    const rp = researchProgress(g, HUMAN, inc.research);
    const t = rp.current ? getTech(rp.current) : undefined;
    if (!t) return tipBox('Research', 'No technology selected. Click to open the research screen and choose one.');
    const queued = g.players[HUMAN].research.queue.length;
    return tipBox(`Researching: ${t.name}`,
      h('div', { class: 'dim tip-para', text: t.description }),
      tipRow('Progress', `${fmt(Math.floor(rp.progress))} / ${fmt(rp.cost)} ${ICON.research}`),
      tipRow('Finishes in', turnsText(rp.turnsLeft)),
      queued > 0 && tipRow('Queued after this', plural(queued, 'technology', 'technologies')),
      h('div', { class: 'faint tip-para' }, 'Click to open the research screen ', kbd('R')));
  });

  // ── left block ──
  const turnEl = h('div', { id: 'turn-counter', class: 'turn-counter' });
  tip(turnEl, 'The current turn. Everyone moves, then the turn ends and all colonies produce.');
  const seedText = h('span', { class: 'mono' });
  const seedEl = h('button', { class: 'seed-chip hud-el', type: 'button', onclick: () => copySeed() }, h('span', { class: 'faint', text: 'SEED' }), seedText, icon('copy'));
  tip(seedEl, 'The galaxy seed. Starting a new game with the same seed and settings creates exactly the same galaxy. Click to copy it.');
  function copySeed(): void {
    const seed = ui.state?.settings.seed ?? '';
    ui.audio.play('click');
    const ok = () => ui.toast(`Seed "${seed}" copied to the clipboard`, 'good');
    const fallback = () => {
      try {
        const ta = h('textarea', { value: seed, style: 'position:fixed;opacity:0;left:-100px' });
        document.body.appendChild(ta); ta.select();
        const done = document.execCommand('copy'); ta.remove();
        if (done) ok(); else ui.toast(`Galaxy seed: ${seed}`);
      } catch { ui.toast(`Galaxy seed: ${seed}`); }
    };
    try {
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText(seed).then(ok, fallback); else fallback();
    } catch { fallback(); }
  }

  // ── buttons ──
  const navBtn = (id: string, ico: Parameters<typeof icon>[0], label: string, key: string, tipText: string, onClick: () => void) => {
    const b = btn(ui, [icon(ico), h('span', { class: 'nav-label', text: label }), kbd(key)], onClick, { id, class: 'nav-btn hud-el' });
    tip(b, () => tipBox(label, tipText, h('div', { class: 'faint tip-para' }, 'Shortcut ', kbd(key))));
    return b;
  };
  const btnResearch = navBtn('btn-research', 'research', 'Research', 'R', 'Open the technology tree and choose what your scientists work on.', () => ui.openScreen('research'));
  const btnDesigner = navBtn('btn-designer', 'designer', 'Ships', 'B', 'Open the ship designer: combine a hull with weapons and utilities to create your own ship classes.', () => ui.openScreen('designer'));
  const diploBadge = h('span', { class: 'nav-badge hidden' });
  const btnDiplomacy = btn(ui, [icon('diplomacy'), h('span', { class: 'nav-label', text: 'Diplomacy' }), kbd('P'), diploBadge], () => ui.openScreen('diplomacy'), { id: 'btn-diplomacy', class: 'nav-btn hud-el' });
  tip(btnDiplomacy, () => {
    const n = ui.state ? pendingProposals(ui.state, HUMAN).length : 0;
    return tipBox('Diplomacy', 'See the other factions, how they feel about you, and declare war or make peace.',
      n > 0 && h('div', { class: 'warn tip-para', text: `${plural(n, 'offer')} waiting for your answer.` }),
      h('div', { class: 'faint tip-para' }, 'Shortcut ', kbd('P')));
  });

  const btnVictory = btn(ui, [icon('victory'), kbd('V')], () => toggleVictory(), { id: 'btn-victory', class: 'nav-btn nav-btn-icon hud-el' });
  tip(btnVictory, () => (victoryPop ? null : tipBox('Victory progress', 'How close you are to each of the three ways to win.', h('div', { class: 'faint tip-para' }, 'Shortcut ', kbd('V')))));

  const muteIcon = h('span', { class: 'ico' });
  const btnMute = btn(ui, [muteIcon], () => toggleMute(), { id: 'btn-mute', class: 'icon-btn hud-el', sfx: null });
  tip(btnMute, () => tipBox(ui.audio.isMuted() ? 'Sound is off' : 'Sound is on', 'Click to turn sound and music on or off.', h('div', { class: 'faint tip-para' }, 'Shortcut ', kbd('M'))));
  const btnMenu = btn(ui, [icon('menu')], () => ui.openScreen('menu'), { id: 'btn-menu', class: 'icon-btn hud-el', sfx: 'open' });
  tip(btnMenu, () => tipBox('Game menu', 'Save, load, help, or quit to the main menu.', h('div', { class: 'faint tip-para' }, 'Shortcut ', kbd('Esc'))));

  function syncMute(): void {
    const muted = ui.audio.isMuted();
    muteIcon.innerHTML = SVG[muted ? 'soundOff' : 'soundOn'];
    btnMute.classList.toggle('muted', muted);
    btnMute.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
  }
  function toggleMute(): void {
    const muted = !ui.audio.isMuted();
    ui.audio.setMuted(muted);
    syncMute();
    if (!muted) ui.audio.play('click');
    ui.toast(muted ? 'Sound off' : 'Sound on');
  }

  // ── victory popover ──
  let victoryPop: HTMLElement | null = null;
  function buildVictory(): HTMLElement {
    const g = ui.game;
    const vp = victoryProgress(g, HUMAN);
    const beaten = vp.conquest.rivalsTotal - vp.conquest.rivalsAlive;
    const row = (title: string, text: string, frac: number, status: string, cls: string) =>
      h('div', { class: 'vp-row' },
        h('div', { class: 'spread' }, h('h4', { text: title }), h('span', { class: `mono ${cls}`, text: status })),
        progressBar(frac, `vp-bar ${cls}`),
        h('div', { class: 'dim vp-text', text }));
    const sci = vp.science;
    return h('div', { class: 'panel victory-pop hud-el' },
      h('div', { class: 'panel-title' }, h('span', {}, 'Ways to win'), h('button', { class: 'x-btn', type: 'button', onclick: () => toggleVictory(), attrs: { 'aria-label': 'Close' } }, icon('close'))),
      h('div', { class: 'panel-body' },
        row('Conquest', 'Leave every rival faction without a single colony.', vp.conquest.rivalsTotal ? beaten / vp.conquest.rivalsTotal : 0,
          `${beaten} / ${vp.conquest.rivalsTotal} rivals defeated`, 'vp-conquest'),
        row('Science', sci.built ? 'The Dyson Sphere is complete.' : sci.hasTech
          ? 'Dyson Theory researched. Now build the Dyson Sphere project in one of your colonies.'
          : 'Research the final technology (Dyson Theory), then build the Dyson Sphere.',
          sci.built ? 1 : sci.hasTech ? 0.5 + 0.5 * (sci.projectProgress / Math.max(1, sci.projectCost)) : Math.min(0.5, 0.5 * g.players[HUMAN].research.researched.length / 20),
          sci.hasTech ? `Dyson Sphere ${Math.floor((100 * sci.projectProgress) / Math.max(1, sci.projectCost))}%` : plural(g.players[HUMAN].research.researched.length, 'technology', 'technologies'), 'vp-science'),
        row('Dominance', `Own ${vp.dominance.needed} of the galaxy's ${vp.dominance.total} star systems (60%).`, vp.dominance.owned / Math.max(1, vp.dominance.needed),
          `${vp.dominance.owned} / ${vp.dominance.needed} systems`, 'vp-dominance'),
        h('div', { class: 'faint vp-foot', text: 'Rival factions can win the same ways — keep an eye on them in the Diplomacy screen.' })));
  }
  function toggleVictory(): void {
    if (victoryPop) { victoryPop.remove(); victoryPop = null; ui.audio.play('close'); btnVictory.classList.remove('active'); return; }
    if (!ui.state) return;
    victoryPop = buildVictory();
    root.parentElement!.appendChild(victoryPop);
    btnVictory.classList.add('active');
    ui.audio.play('open');
  }
  const closeVictory = () => { if (victoryPop) { victoryPop.remove(); victoryPop = null; btnVictory.classList.remove('active'); } };
  document.addEventListener('mousedown', (ev) => {
    if (victoryPop && !victoryPop.contains(ev.target as Node) && !btnVictory.contains(ev.target as Node)) closeVictory();
  });
  ui.on('screen', (s) => { if (s) closeVictory(); });
  ui.on('game', closeVictory);

  // ── assemble ──
  const logo = h('div', { class: 'logo' }, icon('logo', 'logo-mark'), h('span', { class: 'logo-text', text: 'SPACE GAME' }));
  root.append(
    h('div', { class: 'tb-group tb-left' }, logo, turnEl, seedEl),
    h('div', { class: 'tb-group tb-mid' }, resCredits, resProd, resRes, researchWidget),
    h('div', { class: 'tb-group tb-right' }, btnResearch, btnDesigner, btnDiplomacy, btnVictory, h('span', { class: 'tb-sep' }), btnMute, btnMenu),
  );
  syncMute();

  // ── update ──
  let lastGame: unknown = null;
  function update(): void {
    const g = ui.state;
    if (!g) return;
    const instant = lastGame !== g;
    lastGame = g;
    const me = g.players[HUMAN];
    const inc = playerIncome(g, HUMAN);
    tCredits.set(Math.floor(me.credits), instant);
    creditsNet.textContent = signed(inc.net);
    creditsNet.classList.toggle('bad', inc.net < 0);
    creditsNet.classList.toggle('good', inc.net >= 0);
    resCredits.classList.toggle('res-negative', inc.net < 0);
    tProd.set(inc.production, instant);
    tRes.set(inc.research, instant);

    turnEl.replaceChildren(h('span', { class: 'faint', text: 'TURN' }), h('span', { class: 'turn-num mono', text: `Turn ${g.turn}` }));
    seedText.textContent = g.settings.seed;

    const rp = researchProgress(g, HUMAN, inc.research);
    const t = rp.current ? getTech(rp.current) : undefined;
    const canPick = availableTechs(me).length > 0;
    researchWidget.classList.toggle('needs-choice', !t && canPick);
    researchWidget.classList.toggle('all-done', !t && !canPick);
    if (t) {
      rwName.textContent = t.name;
      rwTurns.textContent = `${ICON.turn} ${isFinite(rp.turnsLeft) ? rp.turnsLeft : '∞'}`;
      (rwBar.firstChild as HTMLElement).style.width = `${Math.min(100, (100 * rp.progress) / Math.max(1, rp.cost)).toFixed(1)}%`;
    } else {
      rwName.textContent = canPick ? 'Choose research' : 'All research complete';
      rwTurns.textContent = canPick ? ICON.warning : '';
      (rwBar.firstChild as HTMLElement).style.width = canPick ? '0%' : '100%';
    }

    const offers = pendingProposals(g, HUMAN).length;
    diploBadge.textContent = String(offers);
    diploBadge.classList.toggle('hidden', offers === 0);
    btnDiplomacy.classList.toggle('has-offers', offers > 0);
    if (victoryPop) { const fresh = buildVictory(); victoryPop.replaceWith(fresh); victoryPop = fresh; }
    syncMute();
  }
  ui.on('state', update);
  ui.on('game', (on) => { if (on) update(); });

  return { toggleVictory, toggleMute };
}
