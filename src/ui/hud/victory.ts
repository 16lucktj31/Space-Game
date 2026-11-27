/** The 'victory' screen: who won, how, and the final scoreboard. */
import { PERSONALITIES } from '../../core/data/rules';
import { playerSystems } from '../../core/state';
import { HUMAN, type GameState, type Player, type VictoryType } from '../../core/types';
import type { UI } from '../app';
import { h } from '../dom';
import { btn, icon, tip } from './util';

const TYPE_NAME: Record<VictoryType, string> = { conquest: 'Conquest', science: 'Science', dominance: 'Dominance' };

function explain(g: GameState, winner: Player, type: VictoryType, won: boolean): string {
  const total = Object.keys(g.systems).length;
  const owned = playerSystems(g, winner.id).length;
  const who = won ? 'You' : `The ${winner.name}`;
  if (type === 'conquest') {
    if (won) return 'Every rival faction has lost its last colony. Nobody is left to challenge you — the galaxy is yours.';
    return g.players[HUMAN]?.alive
      ? `The ${winner.name} conquered every other empire's colonies and now rule the galaxy alone.`
      : `Your last colony has fallen. With your empire gone, the ${winner.name} are the strongest power left in the galaxy.`;
  }
  if (type === 'science') {
    return `${who} researched Dyson Theory and completed the Dyson Sphere, a shell that harvests the entire output of a star. No other empire can match that power.`;
  }
  return `${who} control${won ? '' : 's'} ${owned} of the galaxy's ${total} star systems — more than the 60% needed to dominate it.`;
}

export function initVictory(ui: UI): void {
  ui.registerScreen('victory', {
    mount(root) {
      const g = ui.state;
      const w = g?.winner;
      if (!g || !w) {
        root.append(h('div', { class: 'vic-center' }, h('div', { class: 'panel vic-panel' }, h('div', { class: 'panel-body' }, h('p', { text: 'The game is still being played — nobody has won yet.' }), btn(ui, 'Close', () => ui.closeScreen())))));
        return;
      }
      const winner = g.players[w.player];
      const won = w.player === HUMAN;
      root.classList.add(won ? 'vic-won' : 'vic-lost');

      const cols: { label: string; tip: string; get(p: Player): number }[] = [
        { label: 'Colonies', tip: 'Star systems owned at the end', get: (p) => playerSystems(g, p.id).length },
        { label: 'Technologies', tip: 'Technologies researched', get: (p) => p.research.researched.length },
        { label: 'Ships built', tip: 'Ships completed in shipyards', get: (p) => p.stats.shipsBuilt },
        { label: 'Ships lost', tip: 'Own ships destroyed', get: (p) => p.stats.shipsLost },
        { label: 'Ships destroyed', tip: 'Enemy ships destroyed', get: (p) => p.stats.shipsDestroyed },
        { label: 'Battles won', tip: 'Battles won', get: (p) => p.stats.battlesWon },
      ];
      const best = cols.map((c) => Math.max(...g.players.map((p) => c.get(p))));
      const order = g.players.slice().sort((a, b) => Number(b.id === w.player) - Number(a.id === w.player) || a.id - b.id);

      root.append(h('div', { class: 'vic-center' },
        h('div', { class: 'vic-rays', attrs: { 'aria-hidden': 'true' } }),
        h('div', { class: 'vic-kicker', text: `${TYPE_NAME[w.type]} victory · turn ${g.turn}` }),
        h('h1', { class: 'vic-title', text: won ? 'Victory' : 'Defeat' }),
        h('div', { class: 'vic-winner' }, h('span', { class: 'swatch', style: `color:${winner?.color ?? '#fff'}` }),
          h('span', {}, won ? 'Your faction, the ' : 'Winner: the ', h('b', { text: winner?.name ?? 'Unknown' }), won ? ', has won the game.' : '')),
        h('p', { class: 'vic-explain', text: winner ? explain(g, winner, w.type, won) : '' }),
        h('div', { class: 'panel vic-panel' },
          h('div', { class: 'panel-title' }, h('span', { text: 'Final standings' }), h('span', { class: 'faint', text: `Galaxy seed ${g.settings.seed}` })),
          h('table', { class: 'vic-table' },
            h('thead', {}, h('tr', {}, h('th', { text: 'Faction' }), cols.map((c) => tip(h('th', { text: c.label }), c.tip)))),
            h('tbody', {}, order.map((p) => h('tr', { class: `${p.id === w.player ? 'vic-row-winner' : ''} ${p.alive ? '' : 'vic-row-dead'}` },
              h('td', {}, h('div', { class: 'vic-faction' }, h('span', { class: 'swatch', style: `color:${p.color}` }),
                h('div', {}, h('b', { text: p.name }), p.id === HUMAN ? h('span', { class: 'badge', text: 'You' }) : null, p.id === w.player ? h('span', { class: 'badge badge-good', text: 'Winner' }) : null, !p.alive ? h('span', { class: 'badge badge-bad', text: 'Eliminated' }) : null,
                  h('div', { class: 'faint', text: p.personality ? PERSONALITIES[p.personality].title : 'Human player' })))),
              cols.map((c, i) => h('td', { class: `mono ${c.get(p) === best[i] && best[i] > 0 ? 'vic-best' : ''}`, text: String(c.get(p)) }))))))),
        h('div', { class: 'vic-actions' },
          btn(ui, [icon('eye'), ' Keep looking at the map'], () => ui.closeScreen(), { class: 'btn-big', id: 'vic-keep', tip: 'Close this screen and look around the galaxy. The game is over, so you cannot end the turn.' }),
          btn(ui, [icon('exit'), ' Main menu'], () => ui.actions.quitToMenu(), { class: 'btn-big btn-primary', id: 'vic-menu' }))));
    },
  });
}
