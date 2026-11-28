/** After-action summary: the outcome, what each side lost, and what happens to the survivors. */
import type { BattleResult, GameState } from '../../core/types';
import { REPAIR_AT_COLONY, REPAIR_AT_SHIPYARD } from '../../core/data/rules';
import type { SideIndex } from '../../core/combat';
import { COLOR, fmt, h } from '../dom';
import { shipIcon } from './art';
import { statBar } from './panels';
import type { BattleCtx } from './tactical';
import { enemyOf, hullName, plural } from './util';

export type Mood = 'victory' | 'defeat' | 'draw' | 'retreat';

export function moodOf(ctx: BattleCtx, result: BattleResult): Mood {
  const me = ctx.battle.sides[ctx.humanSide].player;
  if (result.winner === me) return 'victory';
  if (result.winner === null) return 'draw';
  return result.retreated ? 'retreat' : 'defeat';
}

export function mountSummary(root: HTMLElement, ctx: BattleCtx, state: GameState, result: BattleResult, onContinue: () => void): HTMLElement {
  const { battle, humanSide } = ctx;
  const mood = moodOf(ctx, result);
  const foe = enemyOf(humanSide);
  const attackerWon = result.winner === result.attacker;
  const captured = result.systemCaptured ? state.systems[result.systemCaptured] : null;
  const headline: Record<Mood, string> = { victory: 'Victory', defeat: 'Defeat', draw: 'Draw', retreat: 'Retreat' };
  let sub: string;
  if (mood === 'victory') sub = result.retreated ? `${ctx.names[foe]} broke off and withdrew.` : `${ctx.names[foe]}'s force at ${ctx.place} has been destroyed.`;
  else if (mood === 'defeat') sub = `Your force at ${ctx.place} has been destroyed.`;
  else if (mood === 'retreat') sub = 'Your fleet withdrew from the battle.';
  else sub = `No decision after ${battle.maxRounds} rounds — both fleets disengage.`;
  let after: string;
  if (result.winner === null) after = 'Nobody holds the field: the attacking fleet stays on the hex it came from.';
  else if (attackerWon) after = humanSide === 0 ? 'Your fleet moves in and holds the hex.' : `${ctx.names[0]}'s fleet moves in and takes the hex.`;
  else after = humanSide === 0 ? 'Your attack was beaten off: your fleet stays on the hex it came from.' : 'The attack was beaten off. You hold the hex.';

  const sideCard = (side: SideIndex) => {
    const pid = battle.sides[side].player;
    const s = result.summary[pid] ?? { shipsBefore: 0, shipsLost: 0, damageDealt: 0, platformsLost: 0 };
    const units = battle.units.filter((u) => u.side === side);
    const plats = units.filter((u) => u.isPlatform).length;
    const stat = (label: string, value: string, cls = '') => h('div', { class: 'bt-sum-stat' }, h('div', { class: `bt-sum-num mono ${cls}` }, value), h('div', { class: 'faint' }, label));
    const sorted = units.slice().sort((a, b) => Number(a.alive) - Number(b.alive));
    return h('div', { class: `bt-sum-card panel ${side === humanSide ? 'mine' : 'foe'}`, style: `--side:${ctx.colors[side]}` },
      h('div', { class: 'bt-brief-card-head' },
        h('div', { class: 'bt-brief-role' }, side === 0 ? 'Attacker' : 'Defender', side === humanSide ? ' — you' : '',
          battle.sides[side].retreated ? ' · retreated' : ''),
        h('h2', { style: `color:${ctx.colors[side]}` }, ctx.names[side])),
      h('div', { class: 'bt-sum-stats' },
        stat('ships before', String(s.shipsBefore)),
        stat('ships lost', String(s.shipsLost), s.shipsLost > 0 ? 'bad' : ''),
        stat('surviving', String(s.shipsBefore - s.shipsLost), s.shipsBefore - s.shipsLost > 0 ? 'good' : ''),
        stat('damage dealt', fmt(s.damageDealt)),
        plats > 0 ? stat('platforms lost', `${s.platformsLost} / ${plats}`, s.platformsLost > 0 ? 'bad' : '') : null),
      h('div', { class: 'bt-sum-list' },
        sorted.map((u) => h('div', { class: `bt-sum-row${u.alive ? '' : ' dead'}` },
          shipIcon(u.hullId, u.alive ? ctx.colors[side] : '#667080', 26, side === 1),
          h('div', { class: 'grow' },
            h('div', null, h('b', null, u.name), h('span', { class: 'faint' }, ` ${hullName(u)}`), u.kills > 0 ? h('span', { class: 'good' }, ` · ${plural(u.kills, 'kill')}`) : null),
            u.alive ? h('div', { class: 'bt-sum-bars' },
              h('span', { class: 'faint' }, 'armour'), statBar('armour', u.armour, u.maxArmour), h('span', { class: 'mono dim' }, `${fmt(Math.round(u.armour))}/${fmt(Math.round(u.maxArmour))}`),
              h('span', { class: 'faint' }, 'hull'), statBar('hull', u.hull, u.maxHull), h('span', { class: 'mono dim' }, `${fmt(Math.max(1, Math.round(u.hull)))}/${fmt(Math.round(u.maxHull))}`))
              : h('div', { class: 'bad' }, '✖ Destroyed')))),
        units.length === 0 ? h('div', { class: 'dim' }, 'No ships took part.') : null),
    );
  };

  const el = h('div', { class: `bt-summary mood-${mood}` },
    h('div', { class: 'bt-sum-head' },
      h('div', { class: 'bt-sum-headline' }, headline[mood]),
      h('div', { class: 'bt-sum-sub' }, sub),
      h('div', { class: 'dim' }, `Battle at ${ctx.place} · ${plural(result.rounds, 'round')} · ${after}`),
      captured ? h('div', { class: `bt-sum-captured ${humanSide === 0 ? 'good' : 'bad'}` },
        humanSide === 0 ? `★ ${captured.name} captured — the colony is yours ★` : `${captured.name} has fallen to ${ctx.names[0]}`) : null),
    h('div', { class: 'bt-sum-sides' }, sideCard(humanSide), sideCard(foe)),
    h('div', { class: 'bt-sum-note dim' },
      h('span', { style: `color:${COLOR.hull}` }, '▰ '), 'Hull and armour damage stays with your ships after the battle. They repair ',
      h('b', null, `${Math.round(REPAIR_AT_COLONY * 100)}% per turn`), ' at a friendly colony (',
      h('b', null, `${Math.round(REPAIR_AT_SHIPYARD * 100)}%`), ' with a shipyard). Shields recharge fully on their own.'),
    h('details', { class: 'bt-sum-log panel' },
      h('summary', null, `Full battle log (${result.log.length} lines)`),
      h('div', { class: 'bt-sum-log-lines' }, result.log.map((line) => h('div', null, line)))),
    h('div', { class: 'bt-sum-actions' },
      h('button', { class: 'btn btn-primary btn-big', id: 'bt-continue', onclick: () => onContinue() }, 'Continue ', h('span', { class: 'kbd' }, 'Enter'))),
  );
  root.appendChild(el);
  return el;
}
